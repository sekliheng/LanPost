import {
  exampleSchema,
  folderSchema,
  projectSchema,
  requestSchema,
  type Example,
  type Folder,
  type HeaderList,
  type Library,
  type Project,
  type RecordMeta,
  type RecordRef,
  type RequestRecord,
} from '../../shared/records.ts';
import type { RequestContent } from '../../shared/requests.ts';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import type { Actor, RecordStore, RecordType } from './recordStore.ts';
import type { WorkspaceService } from './workspaces.ts';

const base = { name: 'name', position: 'position' };

const projectType: RecordType<Project> = {
  type: 'project',
  label: 'project',
  table: 'projects',
  schema: projectSchema,
  columns: { ...base, workspaceId: 'workspace_id', description: 'description' },
  projectId: (project) => project.id,
};

const folderType: RecordType<Folder> = {
  type: 'folder',
  label: 'folder',
  table: 'folders',
  schema: folderSchema,
  columns: {
    ...base,
    projectId: 'project_id',
    parentId: 'parent_id',
    description: 'description',
  },
  projectId: (folder) => folder.projectId,
};

const requestType: RecordType<RequestRecord> = {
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
    settings: 'settings',
  },
  json: ['params', 'pathVariables', 'headers', 'body', 'settings'],
  projectId: (request) => request.projectId,
};

interface Place {
  projectId: string;
  folderId: string | null;
}

interface Sibling {
  ref: RecordRef;
  position: number;
}

const names = { project: 'project', folder: 'folder', request: 'request', example: 'example' };

/** Projects and everything inside them. */
export class LibraryService {
  readonly #db: Db;
  readonly #records: RecordStore;
  readonly #workspaces: WorkspaceService;
  readonly #exampleType: RecordType<Example>;

  constructor(db: Db, records: RecordStore, workspaces: WorkspaceService) {
    this.#db = db;
    this.#records = records;
    this.#workspaces = workspaces;
    this.#exampleType = {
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
    };
  }

  /** Items inside something deleted are deleted with it, so only workspaces need a filter. */
  getAll(): Library {
    const workspaces = this.#workspaces.list();
    const shown = new Set(workspaces.map((w) => w.id));
    const projects = this.#records.list(projectType).filter((p) => shown.has(p.workspaceId));
    const projectIds = new Set(projects.map((p) => p.id));
    const requests = this.#records.list(requestType).filter((r) => projectIds.has(r.projectId));
    const requestIds = new Set(requests.map((r) => r.id));
    return {
      workspaces,
      projects,
      folders: this.#records.list(folderType).filter((f) => projectIds.has(f.projectId)),
      requests,
      examples: this.#records.list(this.#exampleType).filter((e) => requestIds.has(e.requestId)),
    };
  }

  createProject(workspaceId: string, name: string, actor: Actor): Project {
    return this.#records.transaction(() => {
      this.#requireWorkspace(workspaceId);
      const position = after(this.#records.list(projectType, { workspaceId }));
      const fields = { workspaceId, name, description: '', position };
      return this.#records.create(projectType, fields, actor);
    });
  }

  createFolder(projectId: string, parentId: string | null, name: string, actor: Actor): Folder {
    return this.#records.transaction(() => {
      const position = after(this.#children({ projectId, folderId: parentId }));
      const fields = { projectId, parentId, name, description: '', position };
      return this.#records.create(folderType, fields, actor);
    });
  }

  createRequest(place: Place, name: string, content: RequestContent, actor: Actor): RequestRecord {
    return this.#records.transaction(() => {
      const position = after(this.#children(place));
      return this.#records.create(requestType, { ...place, name, ...content, position }, actor);
    });
  }

  updateRequest(id: string, changes: Partial<RequestContent>, actor: Actor): RequestRecord {
    return this.#records.update(requestType, id, changes, actor);
  }

  createExample(
    requestId: string,
    name: string,
    request: RequestContent,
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

  rename({ type, id }: RecordRef, name: string, actor: Actor): void {
    if (type === 'project') this.#records.update(projectType, id, { name }, actor);
    else if (type === 'folder') this.#records.update(folderType, id, { name }, actor);
    else if (type === 'request') this.#records.update(requestType, id, { name }, actor);
    else this.#records.update(this.#exampleType, id, { name }, actor);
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
      const { id, workspaceId, name, description } = this.#records.get(projectType, ref.id);
      const fields = { workspaceId, name: copyName(name), description, position: 0 };
      const copy = this.#records.create(projectType, fields, actor);
      this.#copyChildren({ projectId: id, folderId: null }, copy.id, null, actor);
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

  #copyFolder(source: Folder, place: Place, actor: Actor): RecordRef {
    const { name, description, position } = source;
    const copy = this.#records.create(
      folderType,
      { name, description, position, projectId: place.projectId, parentId: place.folderId },
      actor,
    );
    const from = { projectId: source.projectId, folderId: source.id };
    this.#copyChildren(from, place.projectId, copy.id, actor);
    return { type: 'folder', id: copy.id };
  }

  #copyRequest(source: RequestRecord, place: Place, actor: Actor): RecordRef {
    const { projectId, folderId } = place;
    const copy = this.#records.create(requestType, { ...source, projectId, folderId }, actor);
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
    if (type === 'example') return [];
    if (type === 'request') {
      return asSiblings('example', this.#records.list(this.#exampleType, { requestId: id })).map(
        (s) => s.ref,
      );
    }
    const place = this.#placeOf({ type, id });
    return this.#children(place).flatMap(({ ref }) => [ref, ...this.#descendants(ref)]);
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
        `This ${names[type]} cannot be restored, because what it was in has been deleted.`,
      );
    }
  }
}

const after = (siblings: readonly { position: number }[]) => (siblings.at(-1)?.position ?? 0) + 1;

const asSiblings = (
  type: RecordRef['type'],
  records: readonly { id: string; position: number }[],
): Sibling[] => records.map(({ id, position }) => ({ ref: { type, id }, position }));
