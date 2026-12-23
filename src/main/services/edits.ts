import type { Edit, EditResult } from '../../shared/edits.ts';
import type { RecordRef } from '../../shared/records.ts';
import type { RequestContent } from '../../shared/requests.ts';
import { AppError } from './errors.ts';
import type { LibraryService } from './library.ts';
import type { Actor } from './recordStore.ts';
import type { ScriptTrust } from './scripts.ts';
import type { VariableService } from './variables.ts';

type Scripts = Pick<RequestContent, 'preRequestScript' | 'testScript'>;

/** Whose data an edit changes. */
export interface Target {
  /** The project, or a document that is shared without its project. */
  rootId: string | null;
  /** The person who shares it with us, or null if it is ours. */
  hostPeerId: string | null;
}

const onlyInside = 'Items can only be moved within a shared project. Save a copy instead.';

/** Applies edits, for this user and for people on the network. */
export class EditService {
  readonly #library: LibraryService;
  readonly #variables: VariableService;
  readonly #trust: ScriptTrust;
  readonly #localActor: Actor;

  constructor(
    library: LibraryService,
    variables: VariableService,
    trust: ScriptTrust,
    localActor: Actor,
  ) {
    this.#trust = trust;
    this.#localActor = localActor;
    this.#library = library;
    this.#variables = variables;
  }

  targetOf(edit: Edit): Target {
    const own = { rootId: null, hostPeerId: null };
    // A copy of a whole project is always ours.
    if (edit.kind === 'duplicate' && edit.item.type === 'project') return own;
    // After a deletion in someone else's project, only the project is still here.
    const refs =
      edit.kind === 'restore' && edit.projectId !== null
        ? [{ type: 'project', id: edit.projectId } as const]
        : refsOf(edit);
    const [first = own, ...others] = refs.map((ref) => this.#library.targetOf(ref));
    if (others.some((o) => o.rootId !== first.rootId && (o.hostPeerId ?? first.hostPeerId))) {
      throw new AppError('not_allowed', onlyInside);
    }
    return first;
  }

  /**
   * `rootId` limits what someone else can reach: everything the edit names has to be in that
   * project, or be that document.
   */
  async apply(edit: Edit, actor: Actor, rootId: string | null = null): Promise<EditResult> {
    if (rootId !== null) this.#checkReach(edit, rootId);
    this.noteScripts(edit, actor);
    const library = this.#library;
    const variables = this.#variables;
    const made = (type: RecordRef['type'], { id }: { id: string }): EditResult => [{ type, id }];
    switch (edit.kind) {
      case 'createFolder':
        return made(
          'folder',
          library.createFolder(edit.projectId, edit.parentId, edit.name, actor),
        );
      case 'createRequest':
        return made('request', library.createRequest(edit, edit.name, edit.content, actor));
      case 'createDocument':
        return made(
          'document',
          library.createDocument(edit.projectId, edit.name, edit.content, actor),
        );
      case 'createEnvironment':
        return made('environment', library.createEnvironment(edit.projectId, edit.name, actor));
      case 'createVariable':
        return made('variable', await variables.create(edit, edit, actor));
      case 'createExample': {
        const { requestId, name, request, status, statusText, headers } = edit;
        const response = { status, statusText, headers, body: Buffer.from(edit.body, 'base64') };
        return made('example', library.createExample(requestId, name, request, response, actor));
      }
      case 'updateRequest':
        library.updateRequest(edit.id, edit.changes, actor, edit.base);
        return [];
      case 'updateDocument':
        library.updateDocument(edit.id, edit.content, actor, edit.base);
        return [];
      case 'updateAuth':
        library.updateAuth(edit.item, edit.auth, actor, edit.base);
        return [];
      case 'updateScripts':
        library.updateScripts(edit.item, edit.changes, actor, edit.base);
        return [];
      case 'updateVariable':
        variables.update(edit.id, edit.changes, actor, edit.base);
        return [];
      case 'setSecret':
        await variables.setSecret(edit.id, edit.isSecret, actor);
        return [];
      case 'rename':
        library.rename(edit.item, edit.name, actor, edit.base);
        return [];
      case 'duplicate':
        return [library.duplicate(edit.item, actor)];
      case 'delete':
        return library.delete(edit.item, actor);
      case 'restore':
        library.restore(edit.items, actor);
        return [];
      case 'move':
        library.move(edit.item, edit.parent, edit.beforeId, actor);
        return [];
    }
  }

  /** Remembers who wrote the scripts in an edit, also in one that the owner will apply. */
  noteScripts(edit: Edit, actor: Actor): void {
    const [item, scripts]: [RecordRef | null, Partial<Scripts>] =
      edit.kind === 'createRequest'
        ? [null, edit.content]
        : edit.kind === 'updateRequest'
          ? [{ type: 'request', id: edit.id }, edit.changes]
          : edit.kind === 'updateScripts'
            ? [edit.item, edit.changes]
            : [null, {}];
    const before = item && this.#library.scriptsOf(item);
    for (const field of ['preRequestScript', 'testScript'] as const) {
      const source = scripts[field];
      if (source === undefined) continue;
      if (actor.deviceId === this.#localActor.deviceId) {
        this.#trust.addOwn(source, before?.[field] ?? '');
      } else this.#trust.addForeign(source, actor.deviceId);
    }
  }

  #checkReach(edit: Edit, rootId: string): void {
    const refs = refsOf(edit);
    const isInReach = refs.every((ref) => this.#library.isIn(rootId, ref));
    if (refs.length === 0 || !isInReach) {
      throw new AppError(
        'not_found',
        'This item no longer exists, or it is not part of what is shared with you.',
      );
    }
    const isWhole = 'item' in edit && edit.item.id === rootId;
    const canChangeRoot = ['rename', 'updateAuth', 'updateScripts'].includes(edit.kind);
    if (isWhole && !canChangeRoot) {
      throw new AppError('not_allowed', 'Only the owner can do this with what they share.');
    }
  }
}

/** Every item an edit depends on. Contents of a project name the project itself. */
function refsOf(edit: Edit): RecordRef[] {
  switch (edit.kind) {
    case 'createFolder':
      return inProject(edit.projectId, edit.parentId);
    case 'createRequest':
      return inProject(edit.projectId, edit.folderId);
    case 'createDocument':
    case 'createEnvironment':
      return inProject(edit.projectId, null);
    case 'createVariable':
      if (edit.environmentId !== null) return [{ type: 'environment', id: edit.environmentId }];
      return edit.projectId === null ? [] : inProject(edit.projectId, null);
    case 'createExample':
      return [{ type: 'request', id: edit.requestId }];
    case 'updateRequest':
      return [{ type: 'request', id: edit.id }];
    case 'updateDocument':
      return [{ type: 'document', id: edit.id }];
    case 'updateVariable':
    case 'setSecret':
      return [{ type: 'variable', id: edit.id }];
    case 'updateAuth':
    case 'updateScripts':
    case 'rename':
    case 'duplicate':
    case 'delete':
      return [edit.item];
    case 'restore':
      return edit.items;
    case 'move':
      return edit.parent ? [edit.item, edit.parent] : [edit.item];
  }
}

const inProject = (projectId: string, folderId: string | null): RecordRef[] => [
  { type: 'project', id: projectId },
  ...(folderId === null ? [] : [{ type: 'folder', id: folderId } as const]),
];
