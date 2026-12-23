import { AppError } from './errors.ts';
import type { Db } from '../db/database.ts';
import type { RecordMeta, RecordRef } from '../../shared/records.ts';
import { documentType, exampleTypeFor, folderType, projectType, requestType } from './library.ts';
import type { LocalValues } from './localValues.ts';
import type { RecordStore, RecordType } from './recordStore.ts';
import type { ScriptTrust } from './scripts.ts';
import { environmentType, LOCAL_FIELD, variableType } from './variables.ts';
import type { FoundSecret } from '../../shared/ipc.ts';
import {
  findInRequest,
  findInResponse,
  findInScripts,
  hasSecretText,
  looksSecret,
} from '../../shared/findSecrets.ts';
import type { SharedItem } from '../lan/protocol.ts';

/** Changes whenever the record does, also after a backup was restored. */
export type Stamp = string;
export interface IndexEntry extends RecordRef {
  stamp: Stamp;
}

/**
 * What is shared, as LAN peers see it: reading our own, and keeping copies of theirs. A root is
 * a whole project, or a document that is shared without its project.
 */
export class SharedProjects {
  readonly #db: Db;
  readonly #records: RecordStore;
  readonly #local: LocalValues;
  readonly #exampleType: ReturnType<typeof exampleTypeFor>;

  readonly #trust: ScriptTrust;

  constructor(db: Db, records: RecordStore, local: LocalValues, trust: ScriptTrust) {
    this.#trust = trust;
    this.#db = db;
    this.#records = records;
    this.#local = local;
    this.#exampleType = exampleTypeFor(records);
  }

  /** Everything in a root that is not deleted, parents first. */
  index(rootId: string): IndexEntry[] {
    const stamp = `t.revision || '.' || t.updated_at AS stamp`;
    const plain = (type: string, table: string) =>
      `SELECT '${type}' AS type, t.id, ${stamp} FROM ${table} t
       WHERE t.project_id = @rootId AND t.deleted_at IS NULL`;
    const queries = [
      `SELECT 'project' AS type, t.id, ${stamp} FROM projects t
       WHERE t.id = @rootId AND t.deleted_at IS NULL`,
      `WITH RECURSIVE tree (id, depth) AS (
         SELECT id, 0 FROM folders WHERE project_id = @rootId AND parent_id IS NULL
         UNION ALL
         SELECT f.id, depth + 1 FROM folders f JOIN tree ON f.parent_id = tree.id)
       SELECT 'folder' AS type, t.id, ${stamp} FROM folders t JOIN tree ON tree.id = t.id
       WHERE t.deleted_at IS NULL ORDER BY depth`,
      plain('request', 'requests'),
      `SELECT 'example' AS type, t.id, ${stamp} FROM examples t
       JOIN requests r ON r.id = t.request_id
       WHERE r.project_id = @rootId AND t.deleted_at IS NULL AND r.deleted_at IS NULL`,
      plain('document', 'documents'),
      plain('environment', 'environments'),
      plain('variable', 'variables'),
    ];
    const entries = queries.flatMap(
      (query) => this.#db.prepare(query).all({ rootId }) as IndexEntry[],
    );
    if (entries[0]?.type === 'project') return entries;
    return this.#db
      .prepare(
        `SELECT 'document' AS type, t.id, ${stamp} FROM documents t
         LEFT JOIN projects p ON p.id = t.project_id
         WHERE t.id = @rootId AND t.deleted_at IS NULL AND p.deleted_at IS NULL`,
      )
      .all({ rootId }) as IndexEntry[];
  }

  /** `rootId` is what is shared. Without its project, a document does not tell where it is. */
  read({ type, id }: RecordRef, rootId?: string): SharedItem {
    switch (type) {
      case 'document': {
        const record = this.#records.get(documentType, id);
        return { type, record: id === rootId ? { ...record, projectId: null } : record };
      }
      case 'project':
        return { type, record: this.#records.get(projectType, id) };
      case 'folder':
        return { type, record: this.#records.get(folderType, id) };
      case 'request':
        return { type, record: this.#records.get(requestType, id) };
      case 'environment':
        return { type, record: this.#records.get(environmentType, id) };
      case 'variable':
        return { type, record: this.#records.get(variableType, id) };
      case 'example': {
        const body = this.#db.prepare('SELECT body FROM examples WHERE id = ?').pluck().get(id);
        const record = this.#records.get(this.#exampleType, id);
        return { type, record, body: new Uint8Array(body as Uint8Array) };
      }
    }
  }

  /** Places that look like they hold a secret which sharing this project would send. */
  findSecrets(rootId: string): FoundSecret[] {
    return this.index(rootId).flatMap(({ type, id }) => {
      const item = this.read({ type, id });
      const places =
        item.type === 'request'
          ? [...findInRequest(item.record), ...findInScripts(item.record)]
          : item.type === 'example'
            ? [
                ...findInRequest(item.record.request),
                ...findInResponse(item.record.headers, Buffer.from(item.body).toString('utf8')),
              ]
            : item.type === 'variable' && looksSecret(item.record.key, item.record.value)
              ? ['Shared value']
              : item.type === 'project' || item.type === 'folder'
                ? findInScripts(item.record)
                : item.type === 'document' && hasSecretText(item.record.content)
                  ? ['Text']
                  : [];
      const name = 'name' in item.record ? item.record.name : item.record.key;
      return places.length > 0 ? [{ item: { type, id }, name, places }] : [];
    });
  }

  /** Whether a person may send us a project with this ID: it is new, or came from them. */
  isFrom(peerId: string, rootId: string): boolean {
    const known =
      this.#records.find(projectType, rootId) ?? this.#records.find(documentType, rootId);
    return known === undefined || this.#hostOf(known) === peerId;
  }

  /** The projects a person shares with us. */
  listFrom(peerId: string): string[] {
    return this.#db
      .prepare(
        `SELECT id FROM projects WHERE host_peer_id = @peerId
         UNION ALL SELECT id FROM documents WHERE host_peer_id = @peerId`,
      )
      .pluck()
      .all({ peerId }) as string[];
  }

  /**
   * Stores what the owner sent. Everything has to belong to that project, so nobody can change
   * our own data or put something among it.
   */
  async apply(
    peerId: string,
    workspaceId: string,
    rootId: string,
    items: readonly SharedItem[],
    removed: readonly RecordRef[],
  ): Promise<void> {
    this.#records.transaction(() => {
      // Folders can arrive in any order within one message.
      this.#db.pragma('defer_foreign_keys = ON');
      for (const item of items) this.#put(peerId, workspaceId, rootId, item);
      // It could name a project of ours, or one from someone else.
      const root =
        this.#records.find(projectType, rootId) ?? this.#records.find(documentType, rootId);
      if (root?.hostPeerId !== peerId) throw foreign();
      for (const { type, record } of items) this.#checkParent(rootId, type, record.id);
      this.#remove(rootId, removed);
    });
    // A value the user typed before the owner made the variable secret.
    for (const { type, record } of items) {
      if (type !== 'variable' || !record.isSecret) continue;
      const plain = this.#local.getPlain(record.id, LOCAL_FIELD);
      if (plain) await this.#local.setSecret(record.id, LOCAL_FIELD, plain);
      else if (plain === '') this.#local.delete(record.id, LOCAL_FIELD);
    }
  }

  /** Removes a cached root, with the values the user entered for its variables. */
  removeRoot(peerId: string, rootId: string): void {
    if (!this.listFrom(peerId).includes(rootId)) return;
    this.#records.transaction(() => {
      // Children first, so each one can still be read.
      const entries = this.index(rootId).reverse();
      for (const { type, id } of entries) {
        if (type === 'variable') this.#local.delete(id, LOCAL_FIELD);
        if (type === 'project' || type === 'environment') this.#local.deleteAll(id);
      }
      this.#remove(rootId, entries);
    });
  }

  /** IDs of the secrets and files that a root refers to. */
  privateIds(rootId: string): Set<string> {
    const texts = this.#db
      .prepare(
        `SELECT auth FROM projects WHERE id = @rootId
         UNION ALL SELECT auth FROM folders WHERE project_id = @rootId
         UNION ALL SELECT auth || body || connection || messages FROM requests WHERE project_id = @rootId
         UNION ALL SELECT e.request FROM examples e JOIN requests r ON r.id = e.request_id
           WHERE r.project_id = @rootId`,
      )
      .pluck()
      .iterate({ rootId }) as IterableIterator<string>;
    const ids = new Set<string>();
    for (const text of texts) {
      for (const [, id] of text.matchAll(/"(?:secretId|fileId)":"([^"]+)"/g)) if (id) ids.add(id);
    }
    return ids;
  }

  #put(peerId: string, workspaceId: string, rootId: string, item: SharedItem): void {
    this.#checkOwner(peerId, item.type, item.record.id);
    if ('testScript' in item.record) {
      const { preRequestScript, testScript, updatedBy } = item.record;
      for (const script of [preRequestScript, testScript]) {
        this.#trust.addForeign(script, updatedBy);
      }
    }
    const owner = item.type === 'project' ? item.record.id : undefined;
    if (owner !== undefined && owner !== rootId) throw foreign();
    switch (item.type) {
      case 'project': {
        const known = this.#records.find(projectType, rootId);
        const place = known?.workspaceId ?? workspaceId;
        const record = { ...item.record, workspaceId: place, hostPeerId: peerId };
        return this.#records.putCopy(projectType, record);
      }
      case 'document': {
        const isAlone = item.record.id === rootId;
        if (isAlone !== (item.record.projectId === null)) throw foreign();
        const known = this.#records.find(documentType, item.record.id);
        const place = isAlone
          ? { hostPeerId: peerId, workspaceId: known?.workspaceId ?? workspaceId }
          : { hostPeerId: null, workspaceId: null };
        return this.#records.putCopy(documentType, { ...item.record, ...place });
      }
      case 'folder':
        return this.#records.putCopy(folderType, item.record);
      case 'request':
        return this.#records.putCopy(requestType, item.record);
      case 'environment':
        return this.#records.putCopy(environmentType, item.record);
      case 'variable':
        return this.#records.putCopy(variableType, item.record);
      case 'example':
        this.#records.putCopy(this.#exampleType, item.record);
        this.#db
          .prepare('UPDATE examples SET body = ? WHERE id = ?')
          .run(item.body, item.record.id);
    }
  }

  /** An ID that is already in use must belong to the same person. */
  #checkOwner(peerId: string, type: RecordRef['type'], id: string): void {
    const recordType = this.#typeOf(type);
    const existing = this.#records.find(recordType, id);
    if (!existing) return;
    const project = recordType.projectId(existing);
    const root = project === null ? existing : this.#records.find(projectType, project);
    if (!root || this.#hostOf(root) !== peerId) throw foreign();
  }

  /** Who shares a project, or a document that came without one. */
  #hostOf(root: RecordMeta): string | null {
    if (!('hostPeerId' in root)) return null;
    const { projectId } = root as { projectId?: string | null };
    if (projectId) return this.#records.find(projectType, projectId)?.hostPeerId ?? null;
    return root.hostPeerId as string | null;
  }

  #checkParent(rootId: string, type: RecordRef['type'], id: string): void {
    const folderIn = (folderId: string | null) =>
      folderId === null || this.#records.find(folderType, folderId)?.projectId === rootId;
    const record = this.#typeOf(type);
    const found = this.#records.find(record, id);
    if (!found || (record.projectId(found) ?? found.id) !== rootId) throw foreign();
    const isInside = {
      project: () => true,
      environment: () => true,
      document: () => true,
      example: () => true,
      folder: () => folderIn(this.#records.get(folderType, id).parentId),
      request: () => folderIn(this.#records.get(requestType, id).folderId),
      variable: () => {
        const { environmentId } = this.#records.get(variableType, id);
        return (
          environmentId === null ||
          this.#records.find(environmentType, environmentId)?.projectId === rootId
        );
      },
    }[type]();
    if (!isInside) throw foreign();
  }

  #remove(rootId: string, refs: readonly RecordRef[]): void {
    // Read first: deleting a folder also deletes what is in it.
    const found = refs.flatMap(({ type, id }) => {
      const recordType = this.#typeOf(type);
      const record = this.#records.find(recordType, id);
      // It may have moved to another project that is also shared with us.
      return record && (recordType.projectId(record) ?? record.id) === rootId
        ? [{ recordType, record }]
        : [];
    });
    for (const { recordType, record } of found) this.#records.deleteCopy(recordType, record);
  }

  #typeOf(type: RecordRef['type']): RecordType<RecordMeta> {
    const types = {
      project: projectType,
      folder: folderType,
      request: requestType,
      example: this.#exampleType,
      document: documentType,
      environment: environmentType,
      variable: variableType,
    };
    return types[type] as unknown as RecordType<RecordMeta>;
  }
}

const foreign = () =>
  new AppError('not_allowed', 'The other device sent something that is not part of the project.');
