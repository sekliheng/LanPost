import { workspaceSchema, type Workspace } from '../../shared/records.ts';
import { AppError } from './errors.ts';
import { documentType, projectType } from './library.ts';
import type { Actor, RecordStore, RecordType } from './recordStore.ts';

const workspaceType: RecordType<Workspace> = {
  type: 'workspace',
  label: 'workspace',
  table: 'workspaces',
  schema: workspaceSchema,
  columns: { name: 'name', description: 'description', position: 'position' },
  projectId: () => null,
};

export class WorkspaceService {
  readonly #records: RecordStore;

  constructor(records: RecordStore) {
    this.#records = records;
  }

  list(): Workspace[] {
    return this.#records.list(workspaceType);
  }

  create(name: string, actor: Actor): Workspace {
    return this.#records.transaction(() => {
      const position = (this.list().at(-1)?.position ?? 0) + 1;
      return this.#records.create(workspaceType, { name, description: '', position }, actor);
    });
  }

  rename(id: string, name: string, actor: Actor): Workspace {
    return this.#records.update(workspaceType, id, { name }, actor);
  }

  delete(id: string, actor: Actor): Workspace {
    return this.#records.transaction(() => {
      if (this.list().length === 1) {
        throw new AppError(
          'not_allowed',
          'You need at least one workspace. Create another one first, then delete this one.',
        );
      }
      const shared = [
        ...this.#records.list(projectType),
        ...this.#records.list(documentType),
      ].filter((item) => item.workspaceId === id && item.hostPeerId !== null);
      if (shared.length > 0) {
        throw new AppError(
          'not_allowed',
          'This workspace holds items that others share with you. Leave them first, then delete it.',
        );
      }
      return this.#records.delete(workspaceType, id, actor);
    });
  }

  restore(id: string, actor: Actor): Workspace {
    return this.#records.restore(workspaceType, id, actor);
  }

  /** Gives a new user somewhere to start. */
  ensureOne(actor: Actor): void {
    if (this.list().length === 0) this.create('My workspace', actor);
  }
}
