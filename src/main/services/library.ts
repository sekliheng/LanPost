import {
  documentSchema,
  exampleSchema,
  folderSchema,
  projectSchema,
  requestSchema,
  type DocumentRecord,
  type Environment,
  type Example,
  type Folder,
  type HeaderList,
  type Library,
  type Project,
  type RecordMeta,
  type RecordRef,
  type RequestRecord,
  type Variable,
} from '../../shared/records.ts';
import { effectiveAuth, emptyAuth, type Auth } from '../../shared/auth.ts';
import { replaceLinks } from '../../shared/documentLinks.ts';
import type { RequestContent, RequestData } from '../../shared/requests.ts';
import type { ScriptKind } from '../../shared/scripts.ts';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import type { LocalValues } from './localValues.ts';
import type { Actor, RecordStore, RecordType } from './recordStore.ts';
import type { ScriptInPlace } from './scripts.ts';
import { environmentType, variableType, type VariableService } from './variables.ts';
import type { WorkspaceService } from './workspaces.ts';

const base = { name: 'name', position: 'position' };
const scriptColumns = { preRequestScript: 'pre_request_script', testScript: 'test_script' };
const noScripts = { preRequestScript: '', testScript: '' };

export const projectType: RecordType<Project> = {
  type: 'project',
  label: 'project',
  table: 'projects',
  schema: projectSchema,
  columns: {
    ...base,
    workspaceId: 'workspace_id',
    hostPeerId: 'host_peer_id',
    description: 'description',
    auth: 'auth',
    ...scriptColumns,
  },
  json: ['auth'],
  projectId: (project) => project.id,
};

export const folderType: RecordType<Folder> = {
  type: 'folder',
  label: 'folder',
  table: 'folders',
  schema: folderSchema,
  columns: {
    ...base,
    projectId: 'project_id',
    parentId: 'parent_id',
    description: 'description',
    auth: 'auth',
    ...scriptColumns,
  },
  json: ['auth'],
  projectId: (folder) => folder.projectId,
};

export const requestType: RecordType<RequestRecord> = {
  type: 'request',
  label: 'request',
  table: 'requests',
  schema: requestSchema,
  columns: {
    ...base,
    projectId: 'project_id',
    folderId: 'folder_id',
    description: 'description',
    method: 'method',
    url: 'url',
    params: 'params',
    pathVariables: 'path_variables',
    headers: 'headers',
    body: 'body',
    auth: 'auth',
    settings: 'settings',
    connection: 'connection',
    listeners: 'listeners',
    messages: 'messages',
    ...scriptColumns,
  },
  json: [
    'params',
    'pathVariables',
    'headers',
    'body',
    'auth',
    'settings',
    'connection',
    'listeners',
    'messages',
  ],
  projectId: (request) => request.projectId,
};

export const documentType: RecordType<DocumentRecord> = {
  type: 'document',
  label: 'document',
  table: 'documents',
  schema: documentSchema,
  columns: {
    ...base,
    projectId: 'project_id',
    hostPeerId: 'host_peer_id',
    workspaceId: 'workspace_id',
    content: 'content',
  },
  projectId: (document) => document.projectId,
};

/** An example belongs to a project through its request. */
export const exampleTypeFor = (records: RecordStore): RecordType<Example> => ({
  type: 'example',
  label: 'example',
  table: 'examples',
  schema: exampleSchema,
  columns: {
    ...base,
    requestId: 'request_id',
    request: 'request',
    status: 'status',
    statusText: 'status_text',
    headers: 'headers',
  },
  json: ['request', 'headers'],
  projectId: (example) => records.get(requestType, example.requestId, true).projectId,
});

interface Place {
  projectId: string;
  folderId: string | null;
}

interface Sibling {
  ref: RecordRef;
  position: number;
}

/** Projects and everything inside them. */
export class LibraryService {
  readonly #db: Db;
  readonly #records: RecordStore;
  readonly #workspaces: WorkspaceService;
  readonly #variables: VariableService;
  readonly #local: LocalValues;
  readonly #exampleType: RecordType<Example>;
  /** Requests copied so far, while a project is being copied. */
  #copies = new Map<string, string>();

  constructor(
    db: Db,
    records: RecordStore,
    workspaces: WorkspaceService,
    variables: VariableService,
    local: LocalValues,
  ) {
    this.#variables = variables;
    this.#local = local;
    this.#db = db;
    this.#records = records;
    this.#workspaces = workspaces;
    this.#exampleType = exampleTypeFor(records);
  }

  /** Items inside something deleted are deleted with it, so only workspaces need a filter. */
  getAll(): Library {
    const workspaces = this.#workspaces.list();
    const shown = new Set(workspaces.map((w) => w.id));
    const projects = this.#records.list(projectType).filter((p) => shown.has(p.workspaceId));
    const projectIds = new Set(projects.map((p) => p.id));
    const requests = this.#records.list(requestType).filter((r) => projectIds.has(r.projectId));
    const requestIds = new Set(requests.map((r) => r.id));
    const variables = this.#records
      .list(variableType)
      .filter((v) => v.projectId === null || projectIds.has(v.projectId));
    return {
      workspaces,
      projects,
      folders: this.#records.list(folderType).filter((f) => projectIds.has(f.projectId)),
      requests,
      documents: this.#records
        .list(documentType)
        .filter((d) =>
          d.projectId ? projectIds.has(d.projectId) : shown.has(d.workspaceId ?? ''),
        ),
      examples: this.#records.list(this.#exampleType).filter((e) => requestIds.has(e.requestId)),
      environments: this.#records.list(environmentType).filter((e) => projectIds.has(e.projectId)),
      variables,
      localVariables: this.#variables.listLocal(variables),
      scriptVariables: this.#variables.listSetByScripts(),
    };
  }

  createProject(workspaceId: string, name: string, actor: Actor): Project {
    return this.#records.transaction(() => {
      this.#requireWorkspace(workspaceId);
      const position = after(this.#records.list(projectType, { workspaceId }));
      const place = { workspaceId, hostPeerId: null, position, ...noScripts };
      const fields = { ...place, name, description: '', auth: emptyAuth.none };
      return this.#records.create(projectType, fields, actor);
    });
  }

  createFolder(projectId: string, parentId: string | null, name: string, actor: Actor): Folder {
    return this.#records.transaction(() => {
      const position = after(this.#children({ projectId, folderId: parentId }));
      const fields = {
        ...{ projectId, parentId, name, description: '', position, ...noScripts },
        auth: emptyAuth.inherit,
      };
      return this.#records.create(folderType, fields, actor);
    });
  }

  createRequest(place: Place, name: string, content: RequestContent, actor: Actor): RequestRecord {
    return this.#records.transaction(() => {
      const position = after(this.#children(place));
      return this.#records.create(requestType, { ...place, name, ...content, position }, actor);
    });
  }

  updateRequest(
    id: string,
    changes: Partial<RequestContent>,
    actor: Actor,
    base?: number,
  ): RequestRecord {
    const { connection } = changes;
    if (connection && connection.type !== this.#records.get(requestType, id).connection.type) {
      throw new AppError('not_allowed', 'The type of a request cannot be changed. Make a new one.');
    }
    return this.#records.update(requestType, id, changes, actor, base);
  }

  createDocument(projectId: string, name: string, content: string, actor: Actor): DocumentRecord {
    return this.#records.transaction(() => {
      this.#records.get(projectType, projectId);
      const position = after(this.#records.list(documentType, { projectId }));
      const place = { projectId, hostPeerId: null, workspaceId: null, position };
      return this.#records.create(documentType, { ...place, name, content }, actor);
    });
  }

  updateDocument(id: string, content: string, actor: Actor, base?: number): DocumentRecord {
    return this.#records.update(documentType, id, { content }, actor, base);
  }

  createEnvironment(projectId: string, name: string, actor: Actor): Environment {
    return this.#records.transaction(() => {
      this.#records.get(projectType, projectId);
      const position = after(this.#records.list(environmentType, { projectId }));
      return this.#records.create(environmentType, { projectId, name, position }, actor);
    });
  }

  updateAuth(
    { type, id }: { type: 'project' | 'folder'; id: string },
    auth: Auth,
    actor: Actor,
    base?: number,
  ): void {
    if (type === 'project') this.#records.update(projectType, id, { auth }, actor, base);
    else this.#records.update(folderType, id, { auth }, actor, base);
  }

  updateScripts(
    { type, id }: { type: 'project' | 'folder'; id: string },
    changes: Partial<Pick<RequestContent, 'preRequestScript' | 'testScript'>>,
    actor: Actor,
    base?: number,
  ): void {
    if (type === 'project') this.#records.update(projectType, id, changes, actor, base);
    else this.#records.update(folderType, id, changes, actor, base);
  }

  /** The scripts saved with an item, if it can have any. */
  scriptsOf({ type, id }: RecordRef): typeof noScripts | undefined {
    if (type === 'project') return this.#records.find(projectType, id);
    if (type === 'folder') return this.#records.find(folderType, id);
    return type === 'request' ? this.#records.find(requestType, id) : undefined;
  }

  /** What runs around a request, in order: its project, its folders, then the request. */
  scriptsFor(
    request: { id: string | null; name: string } & typeof noScripts,
    { projectId, folderId }: { projectId: string | null; folderId: string | null },
  ): Record<ScriptKind, ScriptInPlace[]> {
    const parents: { item: RecordRef; record: Folder | Project }[] = [];
    for (let id = folderId; id !== null;) {
      const record = this.#records.get(folderType, id);
      parents.unshift({ item: { type: 'folder', id }, record });
      id = record.parentId;
    }
    if (projectId !== null) {
      const record = this.#records.get(projectType, projectId);
      parents.unshift({ item: { type: 'project', id: projectId }, record });
    }
    const own: RecordRef | null = request.id === null ? null : { type: 'request', id: request.id };
    const saved = (own && this.scriptsOf(own)) ?? noScripts;
    const of = (kind: ScriptKind, field: keyof typeof noScripts): ScriptInPlace[] =>
      [
        ...parents.map(({ item, record }) => ({
          ...{ item, name: record.name, kind, source: record[field], saved: record[field] },
        })),
        { item: own, name: request.name, kind, source: request[field], saved: saved[field] },
      ].filter(({ source }) => source.trim() !== '');
    return { preRequest: of('preRequest', 'preRequestScript'), test: of('test', 'testScript') };
  }

  nameOfEnvironment(id: string): string | undefined {
    const environment = this.#records.find(environmentType, id);
    return environment?.deletedAt === null ? environment.name : undefined;
  }

  /** Every request in a project or folder, in the order of the sidebar, with its folders. */
  requestsIn({ type, id }: { type: 'project' | 'folder'; id: string }): {
    name: string;
    workspaceId: string;
    requests: { request: RequestRecord; path: string[] }[];
  } {
    const requests: { request: RequestRecord; path: string[] }[] = [];
    const visit = (place: Place, path: string[]) => {
      for (const { ref } of this.#children(place)) {
        if (ref.type === 'request') {
          requests.push({ request: this.#records.get(requestType, ref.id), path });
        } else {
          const { name } = this.#records.get(folderType, ref.id);
          visit({ projectId: place.projectId, folderId: ref.id }, [...path, name]);
        }
      }
    };
    const place = this.#placeOf({ type, id });
    visit(place, []);
    const project = this.#records.get(projectType, place.projectId);
    const { name } = type === 'project' ? project : this.#records.get(folderType, id);
    return { name, workspaceId: project.workspaceId, requests };
  }

  /** The project an item is in, or the document itself if we only have that. Who shares it. */
  targetOf({ type, id }: RecordRef): { rootId: string | null; hostPeerId: string | null } {
    const recordType = this.#typeOf(type);
    const record = this.#records.get(recordType, id, true);
    const projectId = recordType.projectId(record);
    if (projectId !== null) return { rootId: projectId, hostPeerId: this.hostOf(projectId) };
    const isAlone = type === 'document';
    return {
      rootId: isAlone ? id : null,
      hostPeerId: isAlone ? this.#records.get(documentType, id, true).hostPeerId : null,
    };
  }

  /** Whether an item, also a deleted one, is in one of our projects or is that document. */
  isIn(rootId: string, { type, id }: RecordRef): boolean {
    const recordType = this.#typeOf(type);
    const record = this.#records.find(recordType, id);
    return (
      record !== undefined &&
      (recordType.projectId(record) === rootId || (type === 'document' && id === rootId))
    );
  }

  /** Who shares a project or a single document with us, or null if it is our own. */
  hostOf(rootId: string | null): string | null {
    if (rootId === null) return null;
    const root =
      this.#records.find(projectType, rootId) ?? this.#records.find(documentType, rootId);
    return root?.hostPeerId ?? null;
  }

  /** Where a request is, or undefined if it was deleted. */
  placeOf(requestId: string): Place | undefined {
    const row = this.#db
      .prepare(
        `SELECT project_id AS projectId, folder_id AS folderId FROM requests
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .get(requestId);
    return row as Place | undefined;
  }

  /** The auth that applies after following "same as parent". */
  effectiveAuth(auth: Auth, place: { projectId: string | null; folderId: string | null }): Auth {
    return effectiveAuth(auth, place, {
      folder: (id) => this.#records.get(folderType, id),
      project: (id) => this.#records.get(projectType, id),
    }).auth;
  }

  createExample(
    requestId: string,
    name: string,
    request: RequestData,
    response: { status: number; statusText: string; headers: HeaderList; body: Uint8Array },
    actor: Actor,
  ): Example {
    return this.#records.transaction(() => {
      this.#records.get(requestType, requestId);
      const { status, statusText, headers, body } = response;
      const position = after(this.#records.list(this.#exampleType, { requestId }));
      const fields = { requestId, name, request, status, statusText, headers, position };
      const example = this.#records.create(this.#exampleType, fields, actor);
      this.#db.prepare('UPDATE examples SET body = ? WHERE id = ?').run(body, example.id);
      return example;
    });
  }

  getExampleBody(id: string): Uint8Array<ArrayBuffer> {
    this.#records.get(this.#exampleType, id);
    const row = this.#db.prepare('SELECT body FROM examples WHERE id = ?').get(id) as {
      body: Uint8Array;
    };
    return new Uint8Array(row.body);
  }

  rename({ type, id }: RecordRef, name: string, actor: Actor, base?: number): void {
    if (type === 'document') this.#records.update(documentType, id, { name }, actor, base);
    else if (type === 'project') this.#records.update(projectType, id, { name }, actor, base);
    else if (type === 'folder') this.#records.update(folderType, id, { name }, actor, base);
    else if (type === 'request') this.#records.update(requestType, id, { name }, actor, base);
    else if (type === 'example') this.#records.update(this.#exampleType, id, { name }, actor, base);
    else if (type === 'environment') {
      this.#records.update(environmentType, id, { name }, actor, base);
    } else throw new AppError('not_allowed', 'A variable is renamed in its table.');
  }

  /** Deletes an item and everything in it. Returns what was deleted, parents first. */
  delete(ref: RecordRef, actor: Actor): RecordRef[] {
    return this.#records.transaction(() => {
      const deleted = [ref, ...this.#descendants(ref)];
      for (const { type, id } of deleted) {
        this.#records.delete<RecordMeta>(this.#typeOf(type), id, actor);
      }
      return deleted;
    });
  }

  /** Undoes a delete. Expects parents before their contents, as `delete` returns them. */
  restore(refs: readonly RecordRef[], actor: Actor): void {
    this.#records.transaction(() => {
      for (const ref of refs) {
        this.#requireParent(ref);
        this.#records.restore<RecordMeta>(this.#typeOf(ref.type), ref.id, actor);
      }
    });
  }

  /** Copies an item and everything in it, and puts the copy right after the original. */
  duplicate(ref: RecordRef, actor: Actor): RecordRef {
    return this.#records.transaction(() => {
      const siblings = this.#siblingsOf(ref);
      const next = siblings[siblings.findIndex((s) => s.ref.id === ref.id) + 1]?.ref.id ?? null;
      const copy = this.#copy(ref, actor);
      this.#place(copy, this.#siblingsOf(copy), next, actor);
      return copy;
    });
  }

  move(item: RecordRef, parent: RecordRef | null, beforeId: string | null, actor: Actor): void {
    this.#records.transaction(() => {
      if (item.type === 'project') {
        if (parent) throw new AppError('not_allowed', 'A project cannot go inside another item.');
      } else if (item.type === 'example') {
        const { requestId } = this.#records.get(this.#exampleType, item.id);
        if (parent?.id !== requestId) {
          throw new AppError('not_allowed', 'An example belongs to its request.');
        }
      } else if (item.type === 'document') {
        if (parent?.type !== 'project') {
          throw new AppError('not_allowed', 'A document can only go inside a project.');
        }
        const { id: projectId } = this.#records.get(projectType, parent.id);
        this.#records.update(documentType, item.id, { projectId }, actor);
      } else if (item.type === 'environment' || item.type === 'variable') {
        throw new AppError('not_allowed', 'This cannot be moved.');
      } else {
        this.#moveInto(item, this.#placeOf(parent), actor);
      }
      this.#place(item, this.#siblingsOf(item), beforeId, actor);
    });
  }

  #moveInto(item: RecordRef, place: Place, actor: Actor): void {
    const { projectId, folderId } = place;
    if (item.type === 'request') {
      this.#records.update(requestType, item.id, { projectId, folderId }, actor);
      return;
    }
    for (let id = folderId; id !== null; id = this.#records.get(folderType, id).parentId) {
      if (id === item.id) {
        throw new AppError('not_allowed', 'A folder cannot be moved into itself.');
      }
    }
    const inside = this.#descendants(item);
    this.#records.update(folderType, item.id, { projectId, parentId: folderId }, actor);
    for (const { type, id } of inside) {
      if (type === 'folder') this.#records.update(folderType, id, { projectId }, actor);
      if (type === 'request') this.#records.update(requestType, id, { projectId }, actor);
    }
  }

  /** Gives an item a position before `beforeId`, or last. */
  #place(
    item: RecordRef,
    siblings: readonly Sibling[],
    beforeId: string | null,
    actor: Actor,
  ): void {
    const others = siblings.filter((s) => s.ref.id !== item.id);
    const found = others.findIndex((s) => s.ref.id === beforeId);
    const index = found < 0 ? others.length : found;
    const previous = others[index - 1]?.position ?? (others[0]?.position ?? 1) - 2;
    const next = others[index]?.position ?? previous + 2;
    const between = (previous + next) / 2;
    if (between > previous && between < next) {
      this.#setPosition(item, between, actor);
      return;
    }
    // No room is left between two neighbours, so number them all again.
    const ordered = [...others.slice(0, index).map((s) => s.ref), item];
    ordered.push(...others.slice(index).map((s) => s.ref));
    ordered.forEach((ref, i) => this.#setPosition(ref, i + 1, actor));
  }

  #setPosition({ type, id }: RecordRef, position: number, actor: Actor): void {
    this.#records.update<RecordMeta & { position: number }>(
      this.#typeOf(type) as unknown as RecordType<RecordMeta & { position: number }>,
      id,
      { position },
      actor,
    );
  }

  #copy(ref: RecordRef, actor: Actor): RecordRef {
    const copyName = (name: string) => `${name.slice(0, 195)} copy`;
    if (ref.type === 'project') {
      const { id, name, ...source } = this.#records.get(projectType, ref.id);
      const fields = { ...source, hostPeerId: null, name: copyName(name), position: 0 };
      const copy = this.#records.create(projectType, fields, actor);
      // What scripts have set for it on this computer.
      this.#local.copy(id, copy.id);
      this.#copies = new Map();
      this.#copyChildren({ projectId: id, folderId: null }, copy.id, null, actor);
      this.#copyVariables({ projectId: id, environmentId: null }, copy.id, null, actor);
      for (const environment of this.#records.list(environmentType, { projectId: id })) {
        this.#copyEnvironment(environment, copy.id, actor);
      }
      for (const document of this.#records.list(documentType, { projectId: id })) {
        const content = replaceLinks(document.content, this.#copies);
        this.#records.create(documentType, { ...document, projectId: copy.id, content }, actor);
      }
      return { type: 'project', id: copy.id };
    }
    if (ref.type === 'folder') {
      const folder = this.#records.get(folderType, ref.id);
      const place = { projectId: folder.projectId, folderId: folder.parentId };
      return this.#copyFolder({ ...folder, name: copyName(folder.name) }, place, actor);
    }
    if (ref.type === 'request') {
      const request = this.#records.get(requestType, ref.id);
      return this.#copyRequest({ ...request, name: copyName(request.name) }, request, actor);
    }
    if (ref.type === 'document') {
      const source = this.#records.get(documentType, ref.id);
      if (source.projectId === null) {
        throw new AppError('not_allowed', 'Choose which of your projects the copy goes to.');
      }
      const fields = { ...source, name: copyName(source.name) };
      return { type: 'document', id: this.#records.create(documentType, fields, actor).id };
    }
    if (ref.type === 'environment') {
      const source = this.#records.get(environmentType, ref.id);
      const copy = { ...source, name: copyName(source.name) };
      return this.#copyEnvironment(copy, source.projectId, actor);
    }
    if (ref.type === 'variable') {
      throw new AppError('not_allowed', 'A variable cannot be duplicated.');
    }
    const example = this.#records.get(this.#exampleType, ref.id);
    const copy = { ...example, name: copyName(example.name) };
    return this.#copyExample(copy, example.requestId, actor);
  }

  #copyChildren(from: Place, projectId: string, folderId: string | null, actor: Actor): void {
    const place = { projectId, folderId };
    for (const { ref } of this.#children(from)) {
      if (ref.type === 'folder') {
        this.#copyFolder(this.#records.get(folderType, ref.id), place, actor);
      } else {
        this.#copyRequest(this.#records.get(requestType, ref.id), place, actor);
      }
    }
  }

  #copyEnvironment(source: Environment, projectId: string, actor: Actor): RecordRef {
    const copy = this.#records.create(environmentType, { ...source, projectId }, actor);
    const from = { projectId: source.projectId, environmentId: source.id };
    this.#local.copy(source.id, copy.id);
    this.#copyVariables(from, projectId, copy.id, actor);
    return { type: 'environment', id: copy.id };
  }

  /** The copies also get this computer's own values. */
  #copyVariables(
    from: Pick<Variable, 'projectId' | 'environmentId'>,
    projectId: string,
    environmentId: string | null,
    actor: Actor,
  ): void {
    for (const source of this.#records.list(variableType, from)) {
      const fields = { ...source, projectId, environmentId };
      this.#local.copy(source.id, this.#records.create(variableType, fields, actor).id);
    }
  }

  #copyFolder(source: Folder, place: Place, actor: Actor): RecordRef {
    const fields = { ...source, projectId: place.projectId, parentId: place.folderId };
    const copy = this.#records.create(folderType, fields, actor);
    const from = { projectId: source.projectId, folderId: source.id };
    this.#copyChildren(from, place.projectId, copy.id, actor);
    return { type: 'folder', id: copy.id };
  }

  #copyRequest(source: RequestRecord, place: Place, actor: Actor): RecordRef {
    const { projectId, folderId } = place;
    const copy = this.#records.create(requestType, { ...source, projectId, folderId }, actor);
    this.#copies.set(source.id, copy.id);
    for (const example of this.#records.list(this.#exampleType, { requestId: source.id })) {
      this.#copyExample(example, copy.id, actor);
    }
    return { type: 'request', id: copy.id };
  }

  #copyExample(source: Example, requestId: string, actor: Actor): RecordRef {
    const copy = this.#records.create(this.#exampleType, { ...source, requestId }, actor);
    this.#db
      .prepare('UPDATE examples SET body = (SELECT body FROM examples WHERE id = ?) WHERE id = ?')
      .run(source.id, copy.id);
    return { type: 'example', id: copy.id };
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

  /** Folders and requests share one order. Checks that the place exists. */
  #children({ projectId, folderId }: Place): Sibling[] {
    this.#records.get(projectType, projectId);
    if (folderId !== null && this.#records.get(folderType, folderId).projectId !== projectId) {
      throw new AppError('invalid_input', 'That folder belongs to another project.');
    }
    const folders = this.#records.list(folderType, { projectId, parentId: folderId });
    const requests = this.#records.list(requestType, { projectId, folderId });
    return [...asSiblings('folder', folders), ...asSiblings('request', requests)].sort(
      (a, b) => a.position - b.position,
    );
  }

  #siblingsOf({ type, id }: RecordRef): Sibling[] {
    if (type === 'project') {
      const { workspaceId } = this.#records.get(projectType, id);
      return asSiblings('project', this.#records.list(projectType, { workspaceId }));
    }
    if (type === 'example') {
      const { requestId } = this.#records.get(this.#exampleType, id);
      return asSiblings('example', this.#records.list(this.#exampleType, { requestId }));
    }
    if (type === 'document') {
      const { projectId } = this.#records.get(documentType, id);
      return asSiblings('document', this.#records.list(documentType, { projectId }));
    }
    if (type === 'environment') {
      const { projectId } = this.#records.get(environmentType, id);
      return asSiblings('environment', this.#records.list(environmentType, { projectId }));
    }
    if (type === 'folder') {
      const { projectId, parentId } = this.#records.get(folderType, id);
      return this.#children({ projectId, folderId: parentId });
    }
    return this.#children(this.#records.get(requestType, id));
  }

  #placeOf(parent: RecordRef | null): Place {
    if (parent?.type === 'project') {
      return { projectId: this.#records.get(projectType, parent.id).id, folderId: null };
    }
    if (parent?.type === 'folder') {
      const folder = this.#records.get(folderType, parent.id);
      return { projectId: folder.projectId, folderId: folder.id };
    }
    throw new AppError('not_allowed', 'This can only go inside a project or folder.');
  }

  /** Everything inside an item, parents first. */
  #descendants({ type, id }: RecordRef): RecordRef[] {
    if (type === 'example' || type === 'variable' || type === 'document') return [];
    if (type === 'environment') return this.#variablesOf({ environmentId: id });
    if (type === 'request') {
      return asSiblings('example', this.#records.list(this.#exampleType, { requestId: id })).map(
        (s) => s.ref,
      );
    }
    const place = this.#placeOf({ type, id });
    const inside = this.#children(place).map((s) => s.ref);
    if (type === 'project') {
      const environments = this.#records.list(environmentType, { projectId: id });
      const documents = this.#records.list(documentType, { projectId: id });
      inside.push(
        ...asSiblings('environment', environments).map((s) => s.ref),
        ...asSiblings('document', documents).map((s) => s.ref),
      );
    }
    const contents = inside.flatMap((ref) => [ref, ...this.#descendants(ref)]);
    if (type !== 'project') return contents;
    return [...contents, ...this.#variablesOf({ projectId: id, environmentId: null })];
  }

  #variablesOf(filter: Partial<Variable>): RecordRef[] {
    return asSiblings('variable', this.#records.list(variableType, filter)).map((s) => s.ref);
  }

  #requireWorkspace(id: string): void {
    if (!this.#workspaces.list().some((w) => w.id === id)) {
      throw new AppError('not_found', 'This workspace no longer exists.');
    }
  }

  #requireParent({ type, id }: RecordRef): void {
    try {
      if (type === 'project') {
        this.#requireWorkspace(this.#records.get(projectType, id, true).workspaceId);
      } else if (type === 'environment') {
        this.#records.get(projectType, this.#records.get(environmentType, id, true).projectId);
      } else if (type === 'document') {
        const { projectId } = this.#records.get(documentType, id, true);
        if (projectId !== null) this.#records.get(projectType, projectId);
      } else if (type === 'variable') {
        const { projectId, environmentId } = this.#records.get(variableType, id, true);
        if (projectId !== null) this.#records.get(projectType, projectId);
        if (environmentId !== null) this.#records.get(environmentType, environmentId);
      } else if (type === 'example') {
        this.#records.get(requestType, this.#records.get(this.#exampleType, id, true).requestId);
      } else {
        const folder = type === 'folder' ? this.#records.get(folderType, id, true) : undefined;
        const { projectId } = folder ?? this.#records.get(requestType, id, true);
        const parentId = folder
          ? folder.parentId
          : this.#records.get(requestType, id, true).folderId;
        this.#records.get(projectType, projectId);
        if (parentId !== null) this.#records.get(folderType, parentId);
      }
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      throw new AppError(
        'not_found',
        `This ${type} cannot be restored, because what it was in has been deleted.`,
      );
    }
  }
}

const after = (siblings: readonly { position: number }[]) => (siblings.at(-1)?.position ?? 0) + 1;

const asSiblings = (
  type: RecordRef['type'],
  records: readonly { id: string; position: number }[],
): Sibling[] => records.map(({ id, position }) => ({ ref: { type, id }, position }));
