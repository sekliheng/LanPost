import { authLabels, type Auth, type SecretText } from '../../../shared/auth.ts';
import {
  describePayload,
  formatLabels,
  mqttVersionLabels,
  socketioVersionLabels,
  transportLabels,
  type Connection,
  type SavedMessage,
} from '../../../shared/realtime/request.ts';
import type { ContentGroup } from '../../../shared/merge.ts';
import type { Body, FormRow, RequestContent, Row } from '../../../shared/requests.ts';

const describeRow = ({ enabled, key, value, description }: Row, shown = value): string =>
  `${enabled ? '' : '(off) '}${key}: ${shown}${description ? `  (${description})` : ''}`;
const describeFormRow = (row: FormRow): string =>
  describeRow(row, row.kind === 'file' ? `file ${row.file?.fileName ?? ''}` : row.value);

const describeSecret = ({ text, secretId }: SecretText): string =>
  secretId === null ? text : '(secret value)';

export function describeAuth(auth: Auth): string {
  const lines = Object.entries(auth)
    .filter(([key]) => key !== 'type')
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : describeSecret(value)}`);
  return [authLabels[auth.type], ...lines].join('\n');
}

function describeBody(body: Body): string {
  switch (body.type) {
    case 'none':
      return 'No body';
    case 'raw':
      return body.text;
    case 'graphql':
      return `${body.query}\n\nVariables:\n${body.variables}`;
    case 'binary':
      return `File ${body.file?.fileName ?? '(none chosen)'}`;
    case 'form-data':
      return body.rows.map(describeFormRow).join('\n');
    case 'urlencoded':
      return body.rows.map((row) => describeRow(row)).join('\n');
  }
}

function describeConnection(connection: Connection): string {
  if (connection.type === 'http') return '';
  const { retry } = connection;
  const reconnect = `Reconnect: ${retry.enabled ? `up to ${retry.maxAttempts} times` : 'no'}`;
  if (connection.type === 'mqtt') {
    const { version, clientId, clean, keepAliveSeconds, sessionExpirySeconds, will } = connection;
    return [
      `MQTT: ${mqttVersionLabels[version]}`,
      `Client ID: ${clientId || 'automatic'}`,
      `Clean start: ${clean ? 'yes' : 'no'}`,
      `Keep alive: ${keepAliveSeconds === 0 ? 'off' : `${keepAliveSeconds} seconds`}`,
      `Session expiry: ${sessionExpirySeconds} seconds`,
      `Last will: ${will.enabled ? `${will.topic}, QoS ${will.qos}${will.retain ? ', retained' : ''}` : 'none'}`,
      ...(will.enabled ? [will.payload.text] : []),
      reconnect,
    ].join('\n');
  }
  if (connection.type === 'socketio') {
    const { version, namespace, path, transports, authPayload, allEvents } = connection;
    return [
      `Client: ${socketioVersionLabels[version]}`,
      `Namespace: ${namespace || 'the path of the URL'}`,
      `Handshake path: ${path}`,
      `Transports: ${transportLabels[transports]}`,
      `Show all events: ${allEvents ? 'yes' : 'no'}`,
      reconnect,
      `Auth payload: ${authPayload.text || 'none'}${authPayload.secretId === null ? '' : ' (with secret values)'}`,
    ].join('\n');
  }
  const { subprotocols, maxMessageMb, pingSeconds } = connection;
  return [
    `Subprotocols: ${subprotocols || 'none'}`,
    `Largest message: ${maxMessageMb} MB`,
    `Ping: ${pingSeconds === 0 ? 'off' : `every ${pingSeconds} seconds`}`,
    reconnect,
  ].join('\n');
}

const describeMessage = (message: SavedMessage): string =>
  message.type !== 'socketio'
    ? `${message.name}${message.type === 'mqtt' ? `: ${message.topic}, QoS ${message.qos}${message.retain ? ', retained' : ''}` : ''} (${formatLabels[message.payload.format]})\n${describePayload(message.payload)}`
    : [
        `${message.name}: ${message.event}${message.ack.enabled ? ` (acknowledged within ${message.ack.timeoutSeconds} s)` : ''}`,
        ...message.args.map((p) => `(${formatLabels[p.format]}) ${describePayload(p)}`),
      ].join('\n');

/** One part of a request as text, for comparing two versions. Secrets are never shown. */
export function describePart(content: RequestContent, part: ContentGroup): string {
  switch (part) {
    case 'url': {
      const rows = content.params.map((row) => describeRow(row));
      const inPath = content.pathVariables.map(({ key, value }) => `:${key} = ${value}`);
      return [content.url, ...rows, ...inPath].join('\n');
    }
    case 'method':
      return content.method;
    case 'headers':
      return content.headers.map((row) => describeRow(row)).join('\n');
    case 'body':
      return describeBody(content.body);
    case 'auth':
      return describeAuth(content.auth);
    case 'preRequestScript':
      return content.preRequestScript;
    case 'testScript':
      return content.testScript;
    case 'connection':
      return describeConnection(content.connection);
    case 'messages':
      return content.messages.map(describeMessage).join('\n\n');
    case 'listeners':
      return content.listeners
        .map((l) =>
          l.type === 'mqtt'
            ? `${l.enabled ? '' : '(off) '}${l.topic}, QoS ${l.qos}, ${l.color}${l.description ? `  (${l.description})` : ''}`
            : `${l.enabled ? '' : '(off) '}${l.event}`,
        )
        .join('\n');
    case 'settings': {
      const { timeoutMs, followRedirects, verifyTls } = content.settings;
      return [
        `Timeout: ${timeoutMs === 0 ? 'none' : `${timeoutMs} ms`}`,
        `Follow redirects: ${followRedirects ? 'yes' : 'no'}`,
        `Verify TLS certificates: ${verifyTls ? 'yes' : 'no'}`,
      ].join('\n');
    }
    default:
      return content.description;
  }
}
