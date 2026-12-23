import type { Auth, SecretText } from '../auth.ts';
import type { Body, FileRef, RequestData } from '../requests.ts';
import { fileNameOf } from './tree.ts';

type ChangeId = (id: string) => string;

const secretOf = ({ text, secretId }: SecretText, change: ChangeId): SecretText => ({
  text,
  secretId: secretId === null ? null : change(secretId),
});

/** The same auth, with other IDs for its secrets. */
export function safeAuth(auth: Auth, change: ChangeId): Auth {
  switch (auth.type) {
    case 'basic':
      return { ...auth, password: secretOf(auth.password, change) };
    case 'bearer':
      return { ...auth, token: secretOf(auth.token, change) };
    case 'apikey':
      return { ...auth, value: secretOf(auth.value, change) };
    case 'oauth2':
      return { ...auth, clientSecret: secretOf(auth.clientSecret, change) };
    default:
      return auth;
  }
}

/** The same request, with other IDs for its secrets and files, and no path in a file name. */
export function safeContent(content: RequestData, change: ChangeId): RequestData {
  const file = (ref: FileRef | null): FileRef | null =>
    ref && { fileId: change(ref.fileId), fileName: fileNameOf(ref.fileName) };
  const body = (source: Body): Body => {
    if (source.type === 'binary') return { ...source, file: file(source.file) };
    if (source.type !== 'form-data') return source;
    return { ...source, rows: source.rows.map((row) => ({ ...row, file: file(row.file) })) };
  };
  const messages = content.messages.map((message) => {
    const { payload } = message;
    if (payload.format !== 'file') return message;
    return { ...message, payload: { ...payload, file: file(payload.file) } };
  });
  const auth = safeAuth(content.auth, change);
  return { ...content, auth, body: body(content.body), messages };
}
