import type { Auth, SecretText } from '../../shared/auth.ts';
import { replaceLinks } from '../../shared/documentLinks.ts';
import type { RecordRef, Variable } from '../../shared/records.ts';
import type { RequestData } from '../../shared/requests.ts';
import type { AuthPayload } from '../../shared/realtime/authPayload.ts';
import { safeContent } from '../../shared/transfer/clean.ts';
import type {
  ProjectTree,
  Scripts,
  Secrets,
  TreeEnvironment,
  TreeItem,
  TreeVariable,
} from '../../shared/transfer/tree.ts';
import type { Db } from '../db/database.ts';
import {
  documentType,
  exampleTypeFor,
  folderType,
  projectType,
  requestType,
  type LibraryService,
} from './library.ts';
import { AUTH_FIELD, type LocalValues } from './localValues.ts';
import type { Actor, RecordStore } from './recordStore.ts';
import type { ScriptTrust } from './scripts.ts';
import { environmentType, LOCAL_FIELD, variableType, type VariableOwner } from './variables.ts';

/** Encrypted already, because a database transaction cannot wait for that. */
type Sealed = ReadonlyMap<string | TreeVariable, Buffer>;

/** Moves whole projects in and out of the database. */
export class TransferService {
  readonly #db: Db;
  readonly #records: RecordStore;
  readonly #library: LibraryService;
  readonly #local: LocalValues;
  readonly #trust: ScriptTrust;

  constructor(
    db: Db,
    records: RecordStore,
    library: LibraryService,
    local: LocalValues,
    trust: ScriptTrust,
  ) {
    this.#trust = trust;
    this.#db = db;
    this.#records = records;
    this.#library = library;
    this.#local = local;
  }

  /**
   * A project as a tree. Unless `withSecrets` is set, it holds no password, token, cookie or
   * value that only this computer has.
   */
  async read(
    projectId: string,
    withSecrets: boolean,
  ): Promise<{ tree: ProjectTree; secrets: Secrets }> {
    const project = this.#records.get(projectType, projectId);
    const secrets: Secrets = new Map();
    const needed = new Set<string>();
    const authOf = (auth: Auth): Auth => {
      const id = secretOf(auth)?.secretId;
      if (id) needed.add(id);
      return auth;
    };
    const contentOf = (record: RequestData): RequestData => {
      const { description, method, url, params, pathVariables, headers, body, auth, settings } =
        record;
      const { connection, listeners, messages } = record;
      const id = payloadOf(record)?.secretId;
      if (id) needed.add(id);
      const content = {
        ...{ description, method, url, params, pathVariables, headers, body, settings },
        ...{ connection, listeners, messages },
      };
      return safeContent({ ...content, auth: authOf(auth) }, (id) => id);
    };

    const exampleType = exampleTypeFor(this.#records);
    const folders = this.#records.list(folderType, { projectId });
    const requests = this.#records.list(requestType, { projectId });
    const itemsIn = (folderId: string | null): TreeItem[] => {
      const inside = [
        ...folders.filter((folder) => folder.parentId === folderId),
        ...requests.filter((request) => request.folderId === folderId),
      ].sort((a, b) => a.position - b.position);
      return inside.map((item): TreeItem => {
        const { id, name } = item;
        if ('parentId' in item) {
          const { description, auth } = item;
          const scripts = scriptsOf(item);
          const fields = { type: 'folder', name, description, scripts } as const;
          return { ...fields, auth: authOf(auth), items: itemsIn(id) };
        }
        const examples = this.#records.list(exampleType, { requestId: id }).map((example) => ({
          name: example.name,
          request: contentOf(example.request),
          status: example.status,
          statusText: example.statusText,
          headers: withSecrets
            ? example.headers
            : example.headers.map(([key, value]): [string, string] => [
                key,
                key.toLowerCase() === 'set-cookie' ? 'left out' : value,
              ]),
          body: Buffer.from(this.#library.getExampleBody(example.id)).toString('base64'),
        }));
        const scripts = scriptsOf(item);
        return { type: 'request', id, name, content: contentOf(item), scripts, examples };
      });
    };
    const variablesOf = (environmentId: string | null) =>
      Promise.all(
        this.#records
          .list(variableType, { projectId, environmentId })
          .map(async ({ id, key, value, isSecret, enabled }): Promise<TreeVariable> => {
            const own = !withSecrets
              ? undefined
              : isSecret
                ? await this.#local.getSecret(id, LOCAL_FIELD)
                : this.#local.getPlain(id, LOCAL_FIELD);
            return { key, value, isSecret, enabled, localValue: own ?? null };
          }),
      );

    const tree: ProjectTree = {
      name: project.name,
      description: project.description,
      auth: authOf(project.auth),
      scripts: scriptsOf(project),
      items: itemsIn(null),
      documents: this.#records
        .list(documentType, { projectId })
        .map(({ name, content }) => ({ name, content })),
      variables: await variablesOf(null),
      environments: await Promise.all(
        this.#records
          .list(environmentType, { projectId })
          .map(async ({ id, name }) => ({ name, variables: await variablesOf(id) })),
      ),
    };
    if (withSecrets) {
      for (const id of needed) {
        const value = await this.#local.getSecret(id, AUTH_FIELD);
        if (value !== undefined) secrets.set(id, value);
      }
    }
    return { tree, secrets };
  }

  /**
   * Adds a project. All of it is saved, or nothing. Unless `isTrusted`, the user is asked before
   * its scripts run.
   */
  async addProject(
    workspaceId: string,
    tree: ProjectTree,
    secrets: Secrets,
    actor: Actor,
    isTrusted = false,
  ): Promise<RecordRef> {
    const variables = [tree, ...tree.environments].flatMap((owner) => owner.variables);
    const sealed = await this.#seal(variables, secrets);
    return this.#records.transaction(() => {
      const { id } = this.#library.createProject(workspaceId, tree.name, actor);
      const { description, auth } = tree;
      const fields = { description, auth, ...asFields(tree.scripts) };
      this.#records.update(projectType, id, fields, actor);
      const scripts = scriptsIn(tree);
      if (isTrusted) this.#trust.approve(scripts);
      else for (const script of scripts) this.#trust.addForeign(script, null);
      for (const secretId of secrets.keys()) this.#put(secretId, AUTH_FIELD, sealed.get(secretId));

      const copies = new Map<string, string>();
      this.#addItems(tree.items, id, null, copies, actor);
      this.#addVariables({ projectId: id, environmentId: null }, tree.variables, sealed, actor);
      for (const environment of tree.environments) {
        this.#addEnvironment(id, environment, sealed, actor);
      }
      for (const { name, content } of tree.documents) {
        this.#library.createDocument(id, name, replaceLinks(content, copies), actor);
      }
      return { type: 'project', id };
    });
  }

  async addEnvironment(
    projectId: string,
    environment: TreeEnvironment,
    actor: Actor,
  ): Promise<RecordRef> {
    const sealed = await this.#seal(environment.variables, new Map());
    return this.#records.transaction(() => ({
      type: 'environment',
      id: this.#addEnvironment(projectId, environment, sealed, actor),
    }));
  }

  /** Those with a name that is taken are added turned off. Returns how many that are. */
  async addGlobals(variables: readonly TreeVariable[], actor: Actor): Promise<number> {
    const sealed = await this.#seal(variables, new Map());
    return this.#records.transaction(() => {
      const existing = this.#records.list(variableType, { scope: 'global' });
      const taken = new Set(existing.filter((v) => v.enabled).map((v) => v.key));
      const isTaken = ({ key, enabled }: TreeVariable) => enabled && taken.has(key);
      const start = existing.at(-1)?.position ?? 0;
      this.#addVariables(
        { projectId: null, environmentId: null },
        variables,
        sealed,
        actor,
        start,
        isTaken,
      );
      return variables.filter(isTaken).length;
    });
  }

  #seal(variables: readonly TreeVariable[], secrets: Secrets): Promise<Sealed> {
    const values = new Map<string | TreeVariable, string>(secrets);
    for (const variable of variables) {
      if (variable.isSecret && variable.localValue) values.set(variable, variable.localValue);
    }
    return this.#local.seal(values);
  }

  #put(recordId: string, field: string, data: Buffer | undefined): void {
    if (data) this.#local.putSealed(recordId, field, data);
  }

  #addItems(
    items: readonly TreeItem[],
    projectId: string,
    folderId: string | null,
    copies: Map<string, string>,
    actor: Actor,
  ): void {
    const exampleType = exampleTypeFor(this.#records);
    items.forEach((item, index) => {
      const { name } = item;
      const position = index + 1;
      if (item.type === 'folder') {
        const { description, auth } = item;
        const place = { projectId, parentId: folderId, position };
        const fields = { ...place, name, description, auth, ...asFields(item.scripts) };
        const folder = this.#records.create(folderType, fields, actor);
        this.#addItems(item.items, projectId, folder.id, copies, actor);
        return;
      }
      const place = { projectId, folderId, position };
      const fields = { ...place, name, ...item.content, ...asFields(item.scripts) };
      const request = this.#records.create(requestType, fields, actor);
      copies.set(item.id, request.id);
      item.examples.forEach(({ body, ...example }, i) => {
        const owner = { requestId: request.id, position: i + 1 };
        const { id } = this.#records.create(exampleType, { ...example, ...owner }, actor);
        const setBody = this.#db.prepare('UPDATE examples SET body = ? WHERE id = ?');
        setBody.run(Buffer.from(body, 'base64'), id);
      });
    });
  }

  #addEnvironment(
    projectId: string,
    { name, variables }: TreeEnvironment,
    sealed: Sealed,
    actor: Actor,
  ): string {
    const { id } = this.#library.createEnvironment(projectId, name, actor);
    this.#addVariables({ projectId, environmentId: id }, variables, sealed, actor);
    return id;
  }

  #addVariables(
    owner: VariableOwner,
    variables: readonly TreeVariable[],
    sealed: Sealed,
    actor: Actor,
    start = 0,
    isTurnedOff: (variable: TreeVariable) => boolean = () => false,
  ): void {
    const { projectId, environmentId } = owner;
    const scope: Variable['scope'] =
      environmentId !== null ? 'environment' : projectId !== null ? 'project' : 'global';
    variables.forEach((variable, index) => {
      const { key, isSecret, localValue } = variable;
      const fields = {
        ...{ scope, projectId, environmentId, key, isSecret },
        value: isSecret ? '' : variable.value,
        enabled: variable.enabled && !isTurnedOff(variable),
        position: start + index + 1,
      };
      const { id } = this.#records.create(variableType, fields, actor);
      if (isSecret) this.#put(id, LOCAL_FIELD, sealed.get(variable));
      else if (localValue !== null) this.#local.setPlain(id, LOCAL_FIELD, localValue);
    });
  }
}

const scriptsOf = (record: { preRequestScript: string; testScript: string }): Scripts => ({
  preRequest: record.preRequestScript,
  test: record.testScript,
});
const asFields = ({ preRequest, test }: Scripts) => ({
  preRequestScript: preRequest,
  testScript: test,
});

/** Every script in a project, folder or request. */
export const scriptsIn = (item: { scripts: Scripts; items?: readonly TreeItem[] }): string[] => [
  item.scripts.preRequest,
  item.scripts.test,
  ...(item.items ?? []).flatMap(scriptsIn),
];

const payloadOf = ({ connection }: RequestData): AuthPayload | undefined =>
  connection.type === 'socketio' ? connection.authPayload : undefined;

/** The password or token in auth settings, if that kind has one. */
export function secretOf(auth: Auth): SecretText | undefined {
  switch (auth.type) {
    case 'basic':
      return auth.password;
    case 'bearer':
      return auth.token;
    case 'apikey':
      return auth.value;
    case 'oauth2':
      return auth.clientSecret;
    case 'none':
    case 'inherit':
      return undefined;
  }
}
