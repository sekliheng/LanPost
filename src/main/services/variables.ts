import {
  environmentSchema,
  variableSchema,
  type Environment,
  type LocalVariable,
  type ScriptVariable,
  type Variable,
} from '../../shared/records.ts';
import {
  addScriptValues,
  buildScopes,
  variablesInScope,
  VariableSet,
  type Scopes,
  type VariableValue,
} from '../../shared/variables.ts';
import { looksSecret } from '../../shared/findSecrets.ts';
import { AppError } from './errors.ts';
import type { EventBus } from './events.ts';
import type { LocalValues } from './localValues.ts';
import type { Actor, RecordStore, RecordType } from './recordStore.ts';

export const environmentType: RecordType<Environment> = {
  type: 'environment',
  label: 'environment',
  table: 'environments',
  schema: environmentSchema,
  columns: { name: 'name', position: 'position', projectId: 'project_id' },
  projectId: (environment) => environment.projectId,
};

export const variableType: RecordType<Variable> = {
  type: 'variable',
  label: 'variable',
  table: 'variables',
  schema: variableSchema,
  columns: {
    scope: 'scope',
    projectId: 'project_id',
    environmentId: 'environment_id',
    key: 'key',
    value: 'value',
    isSecret: 'is_secret',
    enabled: 'enabled',
    position: 'position',
  },
  booleans: ['isSecret', 'enabled'],
  projectId: (variable) => variable.projectId,
};

/** Where a variable's own value on this computer is kept in local_values. */
export const LOCAL_FIELD = 'value';

/** Starts the field of a value whose variable only exists because a script made it here. */
const SCRIPT_FIELD = 'set:';

export interface VariableOwner {
  /** Both are null for a global variable. */
  projectId: string | null;
  environmentId: string | null;
}

/** Variables, with the values that only exist on this computer. */
export class VariableService {
  readonly #records: RecordStore;
  readonly #events: EventBus;
  readonly #local: LocalValues;

  constructor(records: RecordStore, events: EventBus, local: LocalValues) {
    this.#records = records;
    this.#events = events;
    this.#local = local;
  }

  async create(
    owner: VariableOwner,
    { key, value, isSecret }: Pick<Variable, 'key' | 'value' | 'isSecret'>,
    actor: Actor,
  ): Promise<Variable> {
    const variable = this.#create(owner, key, isSecret ? '' : value, isSecret, actor);
    if (isSecret && value !== '') await this.setLocal(variable.id, value);
    return variable;
  }

  #create(
    owner: VariableOwner,
    key: string,
    value: string,
    isSecret: boolean,
    actor: Actor,
  ): Variable {
    return this.#records.transaction(() => {
      let { projectId } = owner;
      const { environmentId } = owner;
      if (environmentId !== null) {
        projectId = this.#records.get(environmentType, environmentId).projectId;
      }
      const scope =
        environmentId !== null ? 'environment' : projectId !== null ? 'project' : 'global';
      const siblings = this.#records.list(variableType, { scope, projectId, environmentId });
      const position = (siblings.at(-1)?.position ?? 0) + 1;
      const fields = { scope, projectId, environmentId, key, value, position } as const;
      const flags = { isSecret, enabled: true };
      return this.#records.create(variableType, { ...fields, ...flags }, actor);
    });
  }

  update(
    id: string,
    changes: Partial<Pick<Variable, 'key' | 'value' | 'enabled'>>,
    actor: Actor,
    base?: number,
  ): Variable {
    const { isSecret } = this.#records.get(variableType, id);
    if (isSecret && changes.value) {
      throw new AppError('not_allowed', 'A secret has no shared value.');
    }
    return this.#records.update(variableType, id, changes, actor, base);
  }

  /** Turning it on moves the value into encrypted storage, and out of the record. */
  async setSecret(id: string, isSecret: boolean, actor: Actor): Promise<void> {
    const variable = this.#records.get(variableType, id);
    if (variable.isSecret === isSecret) return;
    if (isSecret) {
      const value = this.#local.getPlain(id, LOCAL_FIELD) ?? variable.value;
      if (value === '') this.#local.delete(id, LOCAL_FIELD);
      else await this.#local.setSecret(id, LOCAL_FIELD, value);
      this.#records.update(variableType, id, { isSecret, value: '' }, actor);
    } else {
      const value = await this.#local.getSecret(id, LOCAL_FIELD);
      this.#records.update(variableType, id, { isSecret }, actor);
      // It stays on this computer. Only the user can decide to share it.
      if (value === undefined) this.#local.delete(id, LOCAL_FIELD);
      else this.#local.setPlain(id, LOCAL_FIELD, value);
    }
    this.#changed(id);
  }

  async setLocal(id: string, value: string | null): Promise<void> {
    const { isSecret } = this.#records.get(variableType, id);
    // An empty secret counts as missing, so sending says that it has to be filled in.
    if (value === null || (isSecret && value === '')) await this.#local.remove(id, LOCAL_FIELD);
    else if (isSecret) await this.#local.setSecret(id, LOCAL_FIELD, value);
    else this.#local.setPlain(id, LOCAL_FIELD, value);
    this.#changed(id);
  }

  /** The value this computer uses, or empty for a secret. */
  shownValue(id: string): string {
    return this.#local.getPlain(id, LOCAL_FIELD) ?? this.#records.get(variableType, id).value;
  }

  async reveal(id: string): Promise<string | null> {
    return (await this.#local.getSecret(id, LOCAL_FIELD)) ?? null;
  }

  listLocal(variables: readonly Variable[]): LocalVariable[] {
    return variables.map(({ id }) => this.#localOf(id)).filter(({ kind }) => kind !== 'none');
  }

  /** The variables a request can use, with secrets decrypted. Must not leave main. */
  async setFor(
    projectId: string | null,
    environmentId: string | null,
    withSecrets = true,
  ): Promise<VariableSet> {
    return new VariableSet(await this.scopesFor(projectId, environmentId, withSecrets));
  }

  async scopesFor(
    projectId: string | null,
    environmentId: string | null,
    withSecrets = true,
  ): Promise<Scopes> {
    const all = this.#records.list(variableType);
    const variables = variablesInScope(all, { projectId, environmentId });
    const values = new Map<string, string | undefined>();
    for (const { id, isSecret, value } of variables) {
      const own = isSecret
        ? withSecrets
          ? await this.#local.getSecret(id, LOCAL_FIELD)
          : undefined
        : this.#local.getPlain(id, LOCAL_FIELD);
      values.set(id, own ?? (isSecret ? undefined : value));
    }
    let scopes = buildScopes(variables, ({ id }) => values.get(id));
    for (const [scope, ownerId] of [
      ['project', projectId],
      ['environment', environmentId],
    ] as const) {
      const made: [string, VariableValue][] = [];
      for (const { key, value } of this.listSetByScripts(ownerId)) {
        const secret = value === null && withSecrets && ownerId !== null;
        const own = secret ? await this.#local.getSecret(ownerId, SCRIPT_FIELD + key) : value;
        made.push([key, { value: own ?? undefined, isSecret: value === null }]);
      }
      scopes = addScriptValues(scopes, scope, made);
    }
    return scopes;
  }

  /** Variables that only exist here, because a script set them. */
  listSetByScripts(ownerId?: string | null): ScriptVariable[] {
    return this.#local
      .list(SCRIPT_FIELD)
      .filter(({ recordId }) => ownerId === undefined || recordId === ownerId)
      .map(({ recordId, field, kind, plain }) => ({
        ownerId: recordId,
        key: field.slice(SCRIPT_FIELD.length),
        value: kind === 'secret' ? null : (plain ?? ''),
      }));
  }

  async deleteSetByScript(ownerId: string, key: string): Promise<void> {
    await this.#local.remove(ownerId, SCRIPT_FIELD + key);
    this.#setByScriptsChanged(ownerId);
  }

  /**
   * Saves what a script set, for this computer only, so that one person's run never changes what
   * others work with. Null goes back to the shared value.
   */
  async setByScript(
    scope: 'environment' | 'project' | 'global',
    { projectId, environmentId }: VariableOwner,
    key: string,
    value: string | null,
    actor: Actor,
  ): Promise<void> {
    const inScope = variablesInScope(this.#records.list(variableType), {
      ...{ projectId, environmentId },
    });
    const known = inScope.findLast((v) => v.scope === scope && v.key === key);
    if (known) return this.setLocal(known.id, value);
    const isSecret = value !== null && looksSecret(key, value);
    if (scope === 'global') {
      // These are never shared, so it can be an ordinary one.
      const owner = { projectId: null, environmentId: null };
      if (value !== null) await this.create(owner, { key, value, isSecret }, actor);
      return;
    }
    const ownerId = scope === 'environment' ? environmentId : projectId;
    if (ownerId === null) return;
    const field = SCRIPT_FIELD + key;
    if (value === null) await this.#local.remove(ownerId, field);
    else if (isSecret) await this.#local.setSecret(ownerId, field, value);
    else this.#local.setPlain(ownerId, field, value);
    this.#setByScriptsChanged(ownerId);
  }

  #setByScriptsChanged(ownerId: string): void {
    const variables = this.listSetByScripts(ownerId);
    this.#events.emit({ type: 'scriptVariables', ownerId, variables });
  }

  #localOf(variableId: string): LocalVariable {
    const kind = this.#local.kindOf(variableId, LOCAL_FIELD);
    if (kind === 'secret') return { variableId, kind };
    const value = this.#local.getPlain(variableId, LOCAL_FIELD);
    return value === undefined
      ? { variableId, kind: 'none' }
      : { variableId, kind: 'plain', value };
  }

  #changed(id: string): void {
    this.#events.emit({ type: 'localVariable', variable: this.#localOf(id) });
  }
}
