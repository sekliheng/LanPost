import { z } from 'zod';
import type { SettingsSecret } from '../../shared/ipc.ts';
import { defaultSettings, settingsSchema, type Settings } from '../../shared/settings.ts';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import type { EventBus } from './events.ts';
import type { LocalValues } from './localValues.ts';

const windowStateSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  maximized: z.boolean(),
});
export type WindowState = z.infer<typeof windowStateSchema>;

const SETTINGS_KEY = 'app';
const WINDOW_KEY = 'window';
const PROXY_ID = 'settings.proxy';
const SECRET = 'password';

export class SettingsService {
  readonly #db: Db;
  readonly #events: EventBus;
  readonly #local: LocalValues;

  constructor(db: Db, events: EventBus, local: LocalValues) {
    this.#db = db;
    this.#local = local;
    this.#events = events;
  }

  get(): Settings {
    const saved = z.record(z.string(), z.unknown()).safeParse(this.#read(SETTINGS_KEY)).data ?? {};
    const settings: Record<string, unknown> = { ...defaultSettings };
    // One unreadable setting falls back to its default without losing the others.
    for (const [key, schema] of Object.entries(settingsSchema.shape)) {
      const value = schema.safeParse(saved[key]);
      if (value.success) settings[key] = value.data;
    }
    return settingsSchema.parse(settings);
  }

  update(changes: Partial<Settings>): Settings {
    const before = this.get();
    const settings = settingsSchema.parse({ ...before, ...changes });
    // Only setSecret decides whether a password is stored.
    settings.proxy.hasPassword = before.proxy.hasPassword;
    for (const certificate of settings.clientCertificates) {
      certificate.hasPassphrase =
        before.clientCertificates.find((c) => c.id === certificate.id)?.hasPassphrase ?? false;
    }
    for (const { id } of before.clientCertificates) {
      if (!settings.clientCertificates.some((c) => c.id === id)) this.#local.delete(id, SECRET);
    }
    return this.#save(settings);
  }

  async setSecret(secret: SettingsSecret, value: string): Promise<Settings> {
    const recordId = secret.kind === 'proxy' ? PROXY_ID : secret.id;
    const certificateExists = () =>
      secret.kind === 'proxy' || this.get().clientCertificates.some((c) => c.id === secret.id);
    if (!certificateExists()) {
      throw new AppError('not_found', 'This certificate is no longer in the settings.');
    }
    if (value === '') this.#local.delete(recordId, SECRET);
    else await this.#local.setSecret(recordId, SECRET, value);

    const settings = this.get();
    if (secret.kind === 'proxy') settings.proxy.hasPassword = value !== '';
    for (const certificate of settings.clientCertificates) {
      if (certificate.id === recordId) certificate.hasPassphrase = value !== '';
    }
    return this.#save(settings);
  }

  getSecret(secret: SettingsSecret): Promise<string | undefined> {
    return this.#local.getSecret(secret.kind === 'proxy' ? PROXY_ID : secret.id, SECRET);
  }

  #save(settings: Settings): Settings {
    this.#write(SETTINGS_KEY, settings);
    this.#events.emit({ type: 'settings', settings });
    return settings;
  }

  getWindowState(): WindowState | undefined {
    return windowStateSchema.safeParse(this.#read(WINDOW_KEY)).data;
  }

  setWindowState(state: WindowState): void {
    this.#write(WINDOW_KEY, windowStateSchema.parse(state));
  }

  #read(key: string): unknown {
    const row = this.#db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      { value: string } | undefined;
    return row && JSON.parse(row.value);
  }

  #write(key: string, value: unknown): void {
    this.#db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), Date.now());
  }
}
