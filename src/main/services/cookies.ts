import { randomUUID } from 'node:crypto';
import { Cookie as JarCookie, CookieJar } from 'tough-cookie';
import type { Cookie, CookieKey } from '../../shared/cookies.ts';
import type { Db } from '../db/database.ts';
import type { EventBus } from './events.ts';
import type { Encryptor } from './localValues.ts';
import type { Actor } from './recordStore.ts';

interface CookieRow {
  id: string;
  domain: string;
  path: string;
  name: string;
  encryptedValue: Buffer;
  attributes: string;
}

const keyOf = ({ domain, path, name }: CookieKey) => JSON.stringify([domain, path, name]);

/** Cookies of each workspace. Never shared. Values are encrypted in the database. */
export class CookieService {
  readonly #db: Db;
  readonly #events: EventBus;
  readonly #encryptor: Encryptor;
  readonly #actor: Actor;
  readonly #jars = new Map<string, Promise<CookieJar>>();
  /** What the database holds, to write only what changed. */
  readonly #saved = new Map<string, Map<string, string>>();
  #saving: Promise<void> = Promise.resolve();

  constructor(db: Db, events: EventBus, encryptor: Encryptor, actor: Actor) {
    this.#db = db;
    this.#events = events;
    this.#encryptor = encryptor;
    this.#actor = actor;
  }

  async headerFor(workspaceId: string, url: string): Promise<{ name: string; value: string }[]> {
    const jar = await this.#jar(workspaceId);
    return (await jar.getCookies(url)).map(({ key, value }) => ({ name: key, value }));
  }

  /** Keeps the cookies a server set, by the same rules as a browser. */
  async store(workspaceId: string, url: string, headers: readonly string[]): Promise<void> {
    if (headers.length === 0) return;
    const jar = await this.#jar(workspaceId);
    for (const header of headers) await jar.setCookie(header, url, { ignoreError: true });
    await this.#save(workspaceId, jar);
  }

  async list(workspaceId: string): Promise<Cookie[]> {
    const jar = await this.#jar(workspaceId);
    const now = Date.now();
    return (await jar.store.getAllCookies())
      .map(fromJar)
      .filter(({ expiresAt }) => expiresAt === null || expiresAt > now)
      .sort((a, b) => a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name));
  }

  async put(workspaceId: string, cookie: Cookie, previous: CookieKey | null): Promise<void> {
    const jar = await this.#jar(workspaceId);
    const { name, domain, path, value, expiresAt, httpOnly, secure, sameSite, hostOnly } = cookie;
    if (previous) await jar.store.removeCookie(previous.domain, previous.path, previous.name);
    const now = new Date();
    await jar.store.putCookie(
      new JarCookie({
        key: name,
        value,
        // A leading dot is an old way to write a cookie for all names below a domain.
        domain: domain.toLowerCase().replace(/^\./, ''),
        path,
        expires: expiresAt === null ? 'Infinity' : new Date(expiresAt),
        httpOnly,
        secure,
        sameSite: sameSite || undefined,
        hostOnly,
        pathIsDefault: false,
        creation: now,
        lastAccessed: now,
      }),
    );
    await this.#save(workspaceId, jar);
  }

  async delete(workspaceId: string, { domain, path, name }: CookieKey): Promise<void> {
    const jar = await this.#jar(workspaceId);
    await jar.store.removeCookie(domain, path, name);
    await this.#save(workspaceId, jar);
  }

  async clear(workspaceId: string): Promise<void> {
    const jar = await this.#jar(workspaceId);
    await jar.removeAllCookies();
    await this.#save(workspaceId, jar);
  }

  #jar(workspaceId: string): Promise<CookieJar> {
    let jar = this.#jars.get(workspaceId);
    if (!jar) {
      jar = this.#load(workspaceId);
      this.#jars.set(workspaceId, jar);
      // A failed load, such as a locked keychain, is tried again next time.
      jar.catch(() => this.#jars.delete(workspaceId));
    }
    return jar;
  }

  async #load(workspaceId: string): Promise<CookieJar> {
    const jar = new CookieJar(undefined, { looseMode: true });
    const saved = new Map<string, string>();
    const rows = this.#db
      .prepare(
        `SELECT id, domain, path, name, encrypted_value AS encryptedValue, attributes
         FROM cookies WHERE workspace_id = ?`,
      )
      .all(workspaceId) as CookieRow[];
    for (const row of rows) {
      const { domain, path, name, attributes } = row;
      const value = await this.#encryptor.decrypt(row.encryptedValue);
      const cookie = JarCookie.fromJSON({
        ...(JSON.parse(attributes) as object),
        ...{ domain, path, key: name, value },
      });
      if (!cookie) continue;
      await jar.store.putCookie(cookie);
      saved.set(keyOf({ domain, path, name }), signature(cookie));
    }
    this.#saved.set(workspaceId, saved);
    return jar;
  }

  /** One at a time, so that an older state never overwrites a newer one. */
  #save(workspaceId: string, jar: CookieJar): Promise<void> {
    const work = this.#saving.then(() => this.#write(workspaceId, jar));
    this.#saving = work.catch(() => undefined);
    return work;
  }

  async #write(workspaceId: string, jar: CookieJar): Promise<void> {
    const saved = this.#saved.get(workspaceId) ?? new Map<string, string>();
    const current = new Map(
      (await jar.store.getAllCookies()).map((cookie) => [keyOf(fromJar(cookie)), cookie]),
    );
    const gone = [...saved.keys()].filter((key) => !current.has(key));
    const changed = [...current].filter(([key, cookie]) => saved.get(key) !== signature(cookie));
    if (gone.length === 0 && changed.length === 0) return;

    if (changed.length > 0 && !(await this.#encryptor.isAvailable())) {
      // The cookies still work until the app closes. They are never stored as plain text.
      console.error('Cookies were not saved, because secure storage is not available.');
      this.#events.emit({ type: 'cookies', workspaceId });
      return;
    }
    const rows = await Promise.all(
      changed.map(async ([key, cookie]) => ({
        key,
        cookie,
        signature: signature(cookie),
        encrypted: await this.#encryptor.encrypt(cookie.value),
      })),
    );
    this.#db.transaction(() => {
      const remove = this.#db.prepare(
        'DELETE FROM cookies WHERE workspace_id = ? AND domain = ? AND path = ? AND name = ?',
      );
      for (const key of gone) {
        remove.run(workspaceId, ...(JSON.parse(key) as string[]));
        saved.delete(key);
      }
      const upsert = this.#db.prepare(
        `INSERT INTO cookies (id, created_at, updated_at, updated_by, revision, workspace_id,
           domain, path, name, encrypted_value, attributes, expires_at)
         VALUES (@id, @now, @now, @by, 1, @workspaceId,
           @domain, @path, @name, @encrypted, @attributes, @expiresAt)
         ON CONFLICT (workspace_id, domain, path, name) DO UPDATE SET
           updated_at = excluded.updated_at, revision = revision + 1,
           encrypted_value = excluded.encrypted_value, attributes = excluded.attributes,
           expires_at = excluded.expires_at`,
      );
      for (const { key, cookie, signature: written, encrypted } of rows) {
        const { domain, path, name, expiresAt } = fromJar(cookie);
        upsert.run({
          ...{ id: randomUUID(), now: Date.now(), by: this.#actor.deviceId, workspaceId },
          ...{ domain, path, name, encrypted, attributes: attributesOf(cookie), expiresAt },
        });
        saved.set(key, written);
      }
    })();
    this.#saved.set(workspaceId, saved);
    this.#events.emit({ type: 'cookies', workspaceId });
  }
}

/** Everything but the value, which is encrypted instead. */
function attributesOf(cookie: JarCookie): string {
  const attributes: Record<string, unknown> = { ...cookie.toJSON() };
  delete attributes['value'];
  delete attributes['lastAccessed'];
  return JSON.stringify(attributes);
}

/** Changes when anything that is saved changes. Kept in memory only. */
const signature = (cookie: JarCookie) => cookie.value + attributesOf(cookie);

function fromJar(cookie: JarCookie): Cookie {
  const expiry = cookie.expiryTime();
  const sameSite = cookie.sameSite?.toLowerCase();
  return {
    domain: cookie.domain ?? '',
    path: cookie.path ?? '/',
    name: cookie.key,
    value: cookie.value,
    expiresAt: expiry === undefined || !Number.isFinite(expiry) ? null : expiry,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: sameSite === 'strict' || sameSite === 'lax' || sameSite === 'none' ? sameSite : '',
    hostOnly: cookie.hostOnly ?? true,
  };
}
