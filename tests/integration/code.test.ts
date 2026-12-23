import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  emptyRequest,
  newFormRow,
  newRow,
  type RequestContent,
} from '../../src/shared/requests.ts';
import { writeCode, type CodeTarget } from '../../src/shared/transfer/code.ts';
import { plainRequest } from '../../src/shared/transfer/plainRequest.ts';
import { temporaryFolder } from './helpers.ts';
import { readAll, startHttp } from './httpServers.ts';

/** Everything that has a meaning in a shell or a programming language. */
const nasty = `it's "x" \\ $HOME \`id\` $(id) {{no}} %41 <?php ?> \${1} é 😀\t!\n#end`;
const text = (secret: { text: string }) => secret.text;

/** Runs the code, and returns the request that arrived. */
async function run(target: CodeTarget, changes: Partial<RequestContent>) {
  const received: {
    method: string;
    url: string;
    headers: Record<string, unknown>;
    body: string;
  }[] = [];
  const base = await startHttp((request, response) => {
    void readAll(request).then((body) => {
      const { method = '', url = '', headers } = request;
      received.push({ method, url, headers, body: body.toString() });
      response.end('fine');
    });
  });
  const request = { ...emptyRequest(), ...changes, url: base + (changes.url ?? '/') };
  const { plain } = plainRequest(request, changes.auth ?? { type: 'none' }, text);
  const { code } = writeCode(target, plain);
  const folder = temporaryFolder();
  writeFileSync(join(folder, fileName), 'file text');
  const [program, file] = target === 'curl' ? ['bash', 'code.sh'] : [process.execPath, 'code.mjs'];
  writeFileSync(join(folder, file), code);
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(program, [file], { cwd: folder });
    let all = '';
    child.stdout.on('data', (part: Buffer) => (all += part.toString()));
    child.stderr.on('data', (part: Buffer) => (all += part.toString()));
    child.on('error', reject);
    child.on('close', () => resolve(all));
  });
  const [found] = received;
  if (!found) throw new Error(`Nothing arrived. ${output}\n${code}`);
  return found;
}

// Windows has no Bash of its own, and the cURL code is for Bash.
const targets: CodeTarget[] = process.platform === 'win32' ? ['fetch'] : ['curl', 'fetch'];

/** Windows does not allow quotes in file names. */
const fileName = process.platform === 'win32' ? 'a b.txt' : 'a "b".txt';

describe.each(targets)('%s code', (target) => {
  it('sends text exactly as it is', async () => {
    const found = await run(target, {
      method: 'POST',
      url: '/a%20b?q=[1]&r=%27',
      headers: [newRow('X-Quote', `it's "x" $HOME`)],
      body: { type: 'raw', language: 'text', text: nasty },
      auth: { type: 'basic', username: 'ann', password: { text: `p'"$`, secretId: null } },
    });
    expect(found).toMatchObject({ method: 'POST', url: '/a%20b?q=[1]&r=%27', body: nasty });
    expect(found.headers['x-quote']).toBe(`it's "x" $HOME`);
    expect(found.headers['content-type']).toBe('text/plain');
    const [, account = ''] = String(found.headers['authorization']).split(' ');
    expect(Buffer.from(account, 'base64').toString()).toBe(`ann:p'"$`);
  });

  it('sends JSON with the same meaning', async () => {
    const json = JSON.stringify({ a: nasty, n: [1, null], o: {} }, null, 2);
    const body = { type: 'raw', language: 'json', text: json } as const;
    const found = await run(target, { method: 'PUT', body });
    expect(JSON.parse(found.body)).toEqual(JSON.parse(json));
    // Too large to be a number in JavaScript.
    const big = { ...body, text: '{"id": 12345678901234567890}' };
    expect((await run(target, { method: 'PATCH', body: big })).body).toBe(big.text);
  });

  it('sends forms and files', async () => {
    const file = { fileId: crypto.randomUUID(), fileName: `/secret/folder/${fileName}` };
    const rows = [
      newFormRow('note', `@${nasty}`),
      { ...newFormRow('f'), kind: 'file' as const, file },
    ];
    const found = await run(target, { method: 'POST', body: { type: 'form-data', rows } });
    expect(found.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(found.body.replaceAll('\r\n', '\n')).toContain(`@${nasty}`);
    expect(found.body).toContain('file text');
    expect((await run(target, { method: 'POST', body: { type: 'binary', file } })).body).toBe(
      'file text',
    );
  });
});

it('keeps variables readable, also as the start of the URL', () => {
  const { plain } = plainRequest(
    {
      ...emptyRequest(),
      url: '{{base url}}/users/:id/:other?q={{q}}&r=a b',
      pathVariables: [
        { key: 'id', value: '{{id}}', description: '' },
        { key: 'other', value: '', description: '' },
      ],
    },
    { type: 'apikey', key: 'k', value: { text: '{{key}}', secretId: null }, in: 'query' },
    text,
  );
  expect(plain.url).toBe('{{base url}}/users/{{id}}/{{other}}?q={{q}}&r=a%20b&k={{key}}');
});
