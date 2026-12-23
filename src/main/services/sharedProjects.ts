import { AppError } from './errors.ts';
import type { Db } from '../db/database.ts';
import type { RecordMeta, RecordRef } from '../../shared/records.ts';
import { exampleTypeFor, folderType, projectType, requestType } from './library.ts';
import type { LocalValues } from './localValues.ts';
import type { RecordStore, RecordType } from './recordStore.ts';
import { environmentType, LOCAL_FIELD, variableType } from './variables.ts';
import type { FoundSecret } from '../../shared/ipc.ts';
import { findInRequest, findInResponse, looksSecret } from '../../shared/findSecrets.ts';
import type { SharedItem } from '../lan/protocol.ts';

/** Changes whenever the record does, also after a backup was restored. */
export type Stamp = string;
export interface IndexEntry extends RecordRef {
  stamp: Stamp;
}

/** Whole projects as LAN peers see them: reading our own, and keeping copies of theirs. */
export class SharedProjects {
  readonly #db: Db;
  readonly #records: RecordStore;
  readonly #local: LocalValues;
  readonly #exampleType: ReturnType<typeof exampleTypeFor>;

  constructor(db: Db, records: RecordStore, local: LocalValues) {
    this.#db = db;
    this.#records = records;
    this.#local = local;
    this.#exampleType = exampleTypeFor(records);
  }

  /** Everything in a project that is not deleted, parents first. */
  index(projectId: string): IndexEntry[] {
    const stamp = `t.revision || '.' || t.updated_at AS stamp`;
    const plain = (type: string, table: string) =>
      `SELECT '${type}' AS type, t.id, ${stamp} FROM ${table} t
       WHERE t.project_id = @projectId AND t.deleted_at IS NULL`;
    const queries = [
      `SELECT 'project' AS type, t.id, ${stamp} FROM projects t
       WHERE t.id = @projectId AND t.deleted_at IS NULL`,
      `WITH RECURSIVE tree (id, depth) AS (
         SELECT id, 0 FROM folders WHERE project_id = @projectId AND parent_id IS NULL
         UNION ALL
         SELECT f.id, depth + 1 FROM folders f JOIN tree ON f.parent_id = tree.id)
       SELECT 'folder' AS type, t.id, ${stamp} FROM folders t JOIN tree ON tree.id = t.id
       WHERE t.deleted_at IS NULL ORDER BY depth`,
      plain('request', 'requests'),
      `SELECT 'example' AS type, t.id, ${stamp} FROM examples t
       JOIN requests r ON r.id = t.request_id
       WHERE r.project_id = @projectId AND t.deleted_at IS NULL AND r.deleted_at IS NULL`,
      plain('environment', 'environments'),
      plain('variable', 'variables'),
    ];
    const entries = queries.flatMap(
      (query) => this.#db.prepare(query).all({ projectId }) as IndexEntry[],
    );
    return entries[0]?.type === 'project' ? entries : [];
  }

  read({ type, id }: RecordRef): SharedItem {
    switch (type) {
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
  findSecrets(projectId: string): FoundSecret[] {
    return this.index(projectId).flatMap(({ type, id }) => {
      const item = this.read({ type, id });
      const places =
        item.type === 'request'
          ? findInRequest(item.record)
          : item.type === 'example'
            ? [
                ...findInRequest(item.record.request),
                ...findInResponse(item.record.headers, Buffer.from(item.body).toString('utf8')),
              ]
            : item.type === 'variable' && looksSecret(item.record.key, item.record.value)
              ? ['Shared value']
              : [];
      const name = 'name' in item.record ? item.record.name : item.record.key;
      return places.length > 0 ? [{ item: { type, id }, name, places }] : [];
    });
  }

  /** Whether a person may send us a project with this ID: it is new, or came from them. */
  isFrom(peerId: string, projectId: string): boolean {
    const known = this.#records.find(projectType, projectId);
    return known === undefined || known.hostPeerId === peerId;
  }

  /** The projects a person shares with us. */
  listFrom(peerId: string): string[] {
    return this.#db
      .prepare('SELECT id FROM projects WHERE host_peer_id = ?')
      .pluck()
      .all(peerId) as string[];
  }

  /**
   * Stores what the owner sent. Everything has to belong to that project, so nobody can change
   * our own data or put something among it.
   */
  async apply(
    peerId: string,
    workspaceId: string,
    projectId: string,
    items: readonly SharedItem[],
    removed: readonly RecordRef[],
  ): Promise<void> {
    this.#records.transaction(() => {
      // Folders can arrive in any order within one message.
      this.#db.pragma('defer_foreign_keys = ON');
      for (const item of items) this.#put(peerId, workspaceId, projectId, item);
      // It could name a project of ours, or one from someone else.
      if (this.#records.find(projectType, projectId)?.hostPeerId !== peerId) throw foreign();
      for (const { type, record } of items) this.#checkParent(projectId, type, record.id);
      this.#remove(projectId, removed);
    });
    // A value the user typed before the owner made the variable secret.
    for (const { type, record } of items) {
      if (type !== 'variable' || !record.isSecret) continue;
      const plain = this.#local.getPlain(record.id, LOCAL_FIELD);
      if (plain) await this.#local.setSecret(record.id, LOCAL_FIELD, plain);
      else if (plain === '') this.#local.delete(record.id, LOCAL_FIELD);
    }
  }

  /** Removes a cached project, with the values the user entered for its variables. */
  removeProject(peerId: string, projectId: string): void {
    if (!this.listFrom(peerId).includes(projectId)) return;
    this.#records.transaction(() => {
      // Children first, so each one can still be read.
      const entries = this.index(projectId).reverse();
      for (const { type, id } of entries)
        if (type === 'variable') this.#local.delete(id, LOCAL_FIELD);
      this.#remove(projectId, entries);
    });
  }

  #put(peerId: string, workspaceId: string, projectId: string, item: SharedItem): void {
    this.#checkOwner(peerId, item.type, item.record.id);
    const owner = item.type === 'project' ? item.record.id : undefined;
    if (owner !== undefined && owner !== projectId) throw foreign();
    switch (item.type) {
      case 'project': {
        const known = this.#records.find(projectType, projectId);
        const place = known?.workspaceId ?? workspaceId;
        const record = { ...item.record, workspaceId: place, hostPeerId: peerId };
        return this.#records.putCopy(projectType, record);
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
    if (project === null || this.#records.find(projectType, project)?.hostPeerId !== peerId) {
      throw foreign();
    }
  }

  #checkParent(projectId: string, type: RecordRef['type'], id: string): void {
    const folderIn = (folderId: string | null) =>
      folderId === null || this.#records.find(folderType, folderId)?.projectId === projectId;
    const record = this.#typeOf(type);
    const found = this.#records.find(record, id);
    if (!found || record.projectId(found) !== projectId) throw foreign();
    const isInside = {
      project: () => true,
      environment: () => true,
      example: () => true,
      folder: () => folderIn(this.#records.get(folderType, id).parentId),
      request: () => folderIn(this.#records.get(requestType, id).folderId),
      variable: () => {
        const { environmentId } = this.#records.get(variableType, id);
        return (
          environmentId === null ||
          this.#records.find(environmentType, environmentId)?.projectId === projectId
        );
      },
    }[type]();
    if (!isInside) throw foreign();
  }

  #remove(projectId: string, refs: readonly RecordRef[]): void {
    // Read first: deleting a folder also deletes what is in it.
    const found = refs.flatMap(({ type, id }) => {
      const recordType = this.#typeOf(type);
      const record = this.#records.find(recordType, id);
      // It may have moved to another project that is also shared with us.
      return record && recordType.projectId(record) === projectId ? [{ recordType, record }] : [];
    });
    for (const { recordType, record } of found) this.#records.deleteCopy(recordType, record);
  }

  #typeOf(type: RecordRef['type']): RecordType<RecordMeta> {
    const types = {
      project: projectType,
      folder: folderType,
      request: requestType,
      example: this.#exampleType,
      environment: environmentType,
      variable: variableType,
    };
    return types[type] as unknown as RecordType<RecordMeta>;
  }
}

const foreign = () =>
  new AppError('not_allowed', 'The other device sent something that is not part of the project.');
