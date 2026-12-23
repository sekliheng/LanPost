import { authLabels, type Auth, type SecretText } from '../../../shared/auth.ts';
import {
  describePayload,
  formatLabels,
  type Connection,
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
  const { subprotocols, maxMessageMb, pingSeconds, retry } = connection;
  return [
    `Subprotocols: ${subprotocols || 'none'}`,
    `Largest message: ${maxMessageMb} MB`,
    `Ping: ${pingSeconds === 0 ? 'off' : `every ${pingSeconds} seconds`}`,
    `Reconnect: ${retry.enabled ? `up to ${retry.maxAttempts} times` : 'no'}`,
  ].join('\n');
}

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
      return content.messages
        .map(({ name, payload }) => {
          return `${name} (${formatLabels[payload.format]})\n${describePayload(payload)}`;
        })
        .join('\n\n');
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
