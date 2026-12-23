import { createHash } from 'node:crypto';
import type { Edit } from '../../shared/edits.ts';
import { isOnlyReferences, type Auth, type SecretText } from '../../shared/auth.ts';
import type { HeaderList, RecordMeta } from '../../shared/records.ts';
import { emptyRequest } from '../../shared/requests.ts';
import type {
  Body,
  FileRef,
  FormRow,
  RequestContent,
  RequestData,
  Row,
} from '../../shared/requests.ts';
import { hasNoValues, type AuthPayload } from '../../shared/realtime/authPayload.ts';
import {
  mapPayloads,
  type Connection,
  type Listener,
  type Payload,
  type SavedMessage,
} from '../../shared/realtime/request.ts';
import type { SharedItem, WireItem } from './protocol.ts';

/**
 * The only place that decides what leaves this computer. Every field is listed by hand, so a
 * new one is not sent until it is added here, with a test.
 */
export function toWire(item: SharedItem): WireItem {
  switch (item.type) {
    case 'project': {
      const { name, position, description, auth } = item.record;
      const fields = { name, position, description, auth: authOf(auth), ...scriptsOf(item.record) };
      const record = { ...metaOf(item.record), ...fields };
      return { type: 'project', record };
    }
    case 'folder': {
      const { name, position, projectId, parentId, description, auth } = item.record;
      const place = { position, projectId, parentId };
      const fields = { ...place, name, description, auth: authOf(auth), ...scriptsOf(item.record) };
      return { type: 'folder', record: { ...metaOf(item.record), ...fields } };
    }
    case 'request': {
      const { name, position, projectId, folderId } = item.record;
      const place = { position, projectId, folderId };
      const fields = { ...place, name, ...contentOf(item.record) };
      return { type: 'request', record: { ...metaOf(item.record), ...fields } };
    }
    case 'document': {
      const { name, position, projectId, content } = item.record;
      const fields = { name, position, projectId, content };
      return { type: 'document', record: { ...metaOf(item.record), ...fields } };
    }
    case 'environment': {
      const { name, position, projectId } = item.record;
      return { type: 'environment', record: { ...metaOf(item.record), name, position, projectId } };
    }
    case 'variable': {
      const { scope, projectId, environmentId, key, isSecret, enabled, position } = item.record;
      if (scope === 'global' || projectId === null) {
        throw new Error('A global variable must never be shared.');
      }
      const value = isSecret ? '' : item.record.value;
      const fields = { scope, projectId, environmentId, key, value, isSecret, enabled, position };
      return { type: 'variable', record: { ...metaOf(item.record), ...fields } };
    }
    case 'example': {
      const { name, position, requestId, request, status, statusText } = item.record;
      const headers = withoutCookies(item.record.headers);
      const fields = { name, position, requestId, status, statusText, headers };
      const record = { ...metaOf(item.record), ...fields, request: dataOf(request) };
      return { type: 'example', record, body: Buffer.from(item.body).toString('base64') };
    }
  }
}

const metaOf = ({ id, createdAt, updatedAt, updatedBy, revision }: RecordMeta) => ({
  id,
  createdAt,
  updatedAt,
  updatedBy,
  revision,
});

/** Whoever gets these is asked before they run. */
const scriptsOf = ({
  preRequestScript,
  testScript,
}: Pick<RequestContent, 'preRequestScript' | 'testScript'>) => ({ preRequestScript, testScript });

const contentOf = (source: RequestContent): RequestContent => ({
  ...dataOf(source),
  ...scriptsOf(source),
});

const dataOf = (source: RequestData): RequestData => {
  const { description, method, url, params, pathVariables, headers, body, auth } = source;
  const { connection, listeners, messages } = source;
  const { timeoutMs, followRedirects, verifyTls } = source.settings;
  return {
    description,
    method,
    url,
    params: params.map(rowOf),
    pathVariables: pathVariables.map((v) => ({
      key: v.key,
      value: v.value,
      description: v.description,
    })),
    headers: headers.map(rowOf),
    body: bodyOf(body),
    auth: authOf(auth),
    settings: { timeoutMs, followRedirects, verifyTls },
    connection: connectionOf(connection),
    listeners: listeners.map(listenerOf),
    messages: messages.map(messageOf),
  };
};

function connectionOf(connection: Connection): Connection {
  switch (connection.type) {
    case 'http':
      return { type: 'http' };
    case 'websocket': {
      const { subprotocols, maxMessageMb, pingSeconds, retry } = connection;
      const { enabled, maxAttempts } = retry;
      const fields = { subprotocols, maxMessageMb, pingSeconds };
      return { type: 'websocket', ...fields, retry: { enabled, maxAttempts } };
    }
    case 'socketio': {
      const { version, namespace, path, transports, allEvents, retry } = connection;
      const { enabled, maxAttempts } = retry;
      const authPayload = authPayloadOf(connection.authPayload);
      const fields = { version, namespace, path, transports, authPayload, allEvents };
      return { type: 'socketio', ...fields, retry: { enabled, maxAttempts } };
    }
    case 'mqtt': {
      const { version, clientId, clean, keepAliveSeconds, sessionExpirySeconds } = connection;
      const { enabled, maxAttempts } = connection.retry;
      const { topic, payload, qos, retain } = connection.will;
      const { format, text } = payload;
      return {
        ...{ type: 'mqtt', version, clientId, clean, keepAliveSeconds, sessionExpirySeconds },
        will: { enabled: connection.will.enabled, topic, payload: { format, text }, qos, retain },
        retry: { enabled, maxAttempts },
      };
    }
  }
}

/** Its keys and variables. Typed values are left out, even if they were stored by mistake. */
const authPayloadOf = ({ text, secretId }: AuthPayload): AuthPayload => ({
  text: hasNoValues(text) ? text : '',
  secretId,
});

function listenerOf(listener: Listener): Listener {
  const { id, enabled } = listener;
  if (listener.type === 'socketio') {
    return { type: 'socketio', id, event: listener.event, enabled };
  }
  const { topic, qos, color, description } = listener;
  return { type: 'mqtt', id, topic, qos, enabled, color, description };
}

function messageOf(message: SavedMessage): SavedMessage {
  const { id, name } = message;
  if (message.type === 'websocket') {
    return { type: 'websocket', id, name, payload: payloadOf(message.payload) };
  }
  if (message.type === 'mqtt') {
    const { topic, payload, qos, retain, properties } = message;
    const { contentType, responseTopic, correlationData, expirySeconds } = properties;
    const user = properties.user.map(({ key, value }) => ({ key, value }));
    return {
      ...{ type: 'mqtt', id, name, topic, payload: payloadOf(payload), qos, retain },
      properties: { contentType, responseTopic, correlationData, expirySeconds, user },
    };
  }
  const { event, args, ack } = message;
  const { enabled, timeoutSeconds } = ack;
  const fields = { event, args: args.map(payloadOf), ack: { enabled, timeoutSeconds } };
  return { type: 'socketio', id, name, ...fields };
}

/** Of a file, only its name. */
const payloadOf = (payload: Payload): Payload =>
  payload.format === 'file'
    ? { format: 'file', file: fileOf(payload.file) }
    : { format: payload.format, text: payload.text };

const rowOf = ({ id, enabled, key, value, description }: Row): Row => ({
  id,
  enabled,
  key,
  value,
  description,
});

const formRowOf = (row: FormRow): FormRow => ({
  ...rowOf(row),
  kind: row.kind,
  file: fileOf(row.file),
});

/** The name only, even if a path was stored by mistake. */
const fileOf = (file: FileRef | null): FileRef | null =>
  file && { fileId: file.fileId, fileName: file.fileName.split(/[\\/]/).at(-1) ?? '' };

function bodyOf(body: Body): Body {
  switch (body.type) {
    case 'none':
      return { type: 'none' };
    case 'form-data':
      return { type: 'form-data', rows: body.rows.map(formRowOf) };
    case 'urlencoded':
      return { type: 'urlencoded', rows: body.rows.map(rowOf) };
    case 'raw':
      return { type: 'raw', language: body.language, text: body.text };
    case 'binary':
      return { type: 'binary', file: fileOf(body.file) };
    case 'graphql':
      return { type: 'graphql', query: body.query, variables: body.variables };
  }
}

/** The ID tells that there is a secret, so the other person can enter their own. */
const secretOf = ({ text, secretId }: SecretText): SecretText => ({
  text: isOnlyReferences(text) ? text : '',
  secretId,
});

function authOf(auth: Auth): Auth {
  switch (auth.type) {
    case 'none':
      return { type: 'none' };
    case 'inherit':
      return { type: 'inherit' };
    case 'basic':
      return { type: 'basic', username: auth.username, password: secretOf(auth.password) };
    case 'bearer':
      return { type: 'bearer', token: secretOf(auth.token) };
    case 'apikey':
      return { type: 'apikey', key: auth.key, value: secretOf(auth.value), in: auth.in };
    case 'oauth2': {
      const { grant, authUrl, tokenUrl, clientId, scope, clientAuth, redirectUri } = auth;
      const clientSecret = secretOf(auth.clientSecret);
      const fields = { grant, authUrl, tokenUrl, clientId, clientSecret, scope, clientAuth };
      return { type: 'oauth2', ...fields, redirectUri };
    }
  }
}

const withoutCookies = (headers: HeaderList): HeaderList =>
  headers.map(([key, value]) => [key, key.toLowerCase() === 'set-cookie' ? 'not shared' : value]);

/** The same for a change that we ask the owner of a project to make. */
export function editToWire(edit: Edit): Edit {
  switch (edit.kind) {
    case 'createRequest':
      return { ...edit, content: contentOf(edit.content) };
    case 'createExample':
      return {
        ...edit,
        request: dataOf(edit.request),
        headers: withoutCookies(edit.headers),
      };
    case 'updateRequest': {
      const clean = contentOf({ ...emptyRequest(), ...edit.changes } as RequestContent);
      const sent = Object.entries(clean).filter(([field]) => field in edit.changes);
      return { ...edit, changes: Object.fromEntries(sent) };
    }
    case 'updateAuth':
      return { ...edit, auth: authOf(edit.auth) };
    case 'updateScripts': {
      const { preRequestScript, testScript } = edit.changes;
      const changes = {
        ...(preRequestScript !== undefined && { preRequestScript }),
        ...(testScript !== undefined && { testScript }),
      };
      return { ...edit, changes };
    }
    case 'createVariable':
      return { ...edit, value: edit.isSecret ? '' : edit.value };
    default:
      return edit;
  }
}

/**
 * The ID that something of the sender gets here. Without this, someone who knows the ID of our
 * password, because we once shared a request with them, could send us a request that passes the
 * password on to their own server.
 */
export function foreignId(senderId: string, id: string): string {
  const hex = createHash('sha256').update(`${senderId}/${id}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Replaces the IDs of secrets and files. */
function replaceIds(own: (id: string) => string) {
  const secret = ({ text, secretId }: SecretText): SecretText => ({
    text,
    secretId: secretId && own(secretId),
  });
  const file = (ref: FileRef | null) => ref && { ...ref, fileId: own(ref.fileId) };
  const auth = (source: Auth): Auth => {
    if (source.type === 'basic') return { ...source, password: secret(source.password) };
    if (source.type === 'bearer') return { ...source, token: secret(source.token) };
    if (source.type === 'apikey') return { ...source, value: secret(source.value) };
    if (source.type === 'oauth2') return { ...source, clientSecret: secret(source.clientSecret) };
    return source;
  };
  const body = (source: Body): Body => {
    if (source.type === 'binary') return { ...source, file: file(source.file) };
    if (source.type !== 'form-data') return source;
    return { ...source, rows: source.rows.map((row) => ({ ...row, file: file(row.file) })) };
  };
  const messages = (source: readonly SavedMessage[]): SavedMessage[] =>
    source.map((message) =>
      mapPayloads(message, (p) => (p.format === 'file' ? { ...p, file: file(p.file) } : p)),
    );
  const connection = (source: Connection): Connection =>
    source.type === 'socketio' ? { ...source, authPayload: secret(source.authPayload) } : source;
  const content = <T extends RequestData>(request: T): T => ({
    ...request,
    auth: auth(request.auth),
    body: body(request.body),
    connection: connection(request.connection),
    messages: messages(request.messages),
  });
  return { auth, body, connection, messages, content };
}

/** Replaces the IDs in a change, and tells `own` about each one. */
export function replaceEditIds(edit: Edit, own: (id: string) => string): Edit {
  const { auth, body, connection, messages, content } = replaceIds(own);
  switch (edit.kind) {
    case 'createRequest':
      return { ...edit, content: content(edit.content) };
    case 'createExample':
      return { ...edit, request: content(edit.request) };
    case 'updateRequest': {
      const { changes } = edit;
      return {
        ...edit,
        changes: {
          ...changes,
          ...(changes.auth && { auth: auth(changes.auth) }),
          ...(changes.body && { body: body(changes.body) }),
          ...(changes.connection && { connection: connection(changes.connection) }),
          ...(changes.messages && { messages: messages(changes.messages) }),
        },
      };
    }
    case 'updateAuth':
      return { ...edit, auth: auth(edit.auth) };
    default:
      return edit;
  }
}

/** What the owner of a project sent, with IDs that only this sender's items can have. */
export function fromWire(item: WireItem, senderId: string): SharedItem {
  const { auth, content } = replaceIds((id) => foreignId(senderId, id));
  const deletedAt = null;
  switch (item.type) {
    case 'project':
      return { ...item, record: { ...item.record, auth: auth(item.record.auth), deletedAt } };
    case 'folder':
      return { ...item, record: { ...item.record, auth: auth(item.record.auth), deletedAt } };
    case 'request':
      return { ...item, record: { ...content(item.record), deletedAt } };
    case 'document': {
      const record = { ...item.record, hostPeerId: null, workspaceId: null, deletedAt };
      return { ...item, record };
    }
    case 'environment':
      return { ...item, record: { ...item.record, deletedAt } };
    case 'variable':
      return { ...item, record: { ...item.record, deletedAt } };
    case 'example': {
      const record = { ...item.record, request: content(item.record.request), deletedAt };
      return { type: 'example', record, body: Buffer.from(item.body, 'base64') };
    }
  }
}

/** A change from someone else. The IDs we once sent them for this project are turned back. */
export function editFromWire(
  edit: Edit,
  {
    senderId,
    ownId,
    privateIds,
  }: { senderId: string; ownId: string; privateIds: () => Set<string> },
): Edit {
  let known: Map<string, string> | undefined;
  return replaceEditIds(edit, (id) => {
    known ??= new Map([...privateIds()].map((own) => [foreignId(ownId, own), own]));
    return known.get(id) ?? foreignId(senderId, id);
  });
}
