import { z } from 'zod';
import type { PlainRequest } from './plainRequest.ts';

export const codeTargetSchema = z.enum(['curl', 'fetch', 'axios', 'python', 'go', 'php']);
export type CodeTarget = z.infer<typeof codeTargetSchema>;

export const codeTargets: Record<CodeTarget, { label: string; language: string }> = {
  curl: { label: 'cURL', language: 'shell' },
  fetch: { label: 'JavaScript fetch', language: 'javascript' },
  axios: { label: 'JavaScript Axios', language: 'javascript' },
  python: { label: 'Python requests', language: 'python' },
  go: { label: 'Go', language: 'go' },
  php: { label: 'PHP', language: 'php' },
};

/** Writes a request as code. Every value is quoted, so it cannot become code itself. */
export function writeCode(
  target: CodeTarget,
  request: PlainRequest,
): { code: string; notes: string[] } {
  const notes: string[] = [];
  const writers = { curl, fetch: fetchCode, axios, python, go, php };
  return { code: `${writers[target](request, notes)}\n`, notes };
}

const indent = (text: string, by: string) => text.replace(/\n(?=[^\n])/g, `\n${by}`);
const typeOf = ({ headers }: PlainRequest) =>
  headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';

/** For languages where a header can only appear once. */
function mergedHeaders({ headers }: PlainRequest): [string, string][] {
  const merged = new Map<string, [string, string]>();
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    const before = merged.get(key);
    const separator = key === 'cookie' ? '; ' : ', ';
    merged.set(key, before ? [before[0], before[1] + separator + value] : [name, value]);
  }
  return [...merged.values()];
}

// cURL

const shell = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;
/** Quotes a file name inside the value of --form. */
const formFile = (name: string) => `"${name.replace(/[\\"]/g, '\\$&')}"`;

function curl(request: PlainRequest, notes: string[]): string {
  const { method, url, headers, basic, body, followRedirects, verifyTls } = request;
  const lines: string[] = [];
  // These characters have a meaning of their own in curl.
  if (/[[\]{}]/.test(url)) lines.push('--globoff');
  if (followRedirects) lines.push('--location');
  if (!verifyTls) lines.push('--insecure');
  const implied = body.kind === 'none' ? 'GET' : 'POST';
  if (method === 'HEAD' && body.kind === 'none') lines.push('--head');
  else if (method !== implied) lines.push(`--request ${shell(method)}`);
  if (basic) lines.push(`--user ${shell(`${basic.username}:${basic.password}`)}`);
  for (const [name, value] of headers) {
    lines.push(`--header ${shell(value.trim() === '' ? `${name};` : `${name}: ${value}`)}`);
  }
  switch (body.kind) {
    case 'text':
      lines.push(`--data-raw ${shell(body.text)}`);
      break;
    case 'file':
      lines.push(`--data-binary ${shell(`@${body.fileName}`)}`);
      break;
    case 'form':
      for (const field of body.fields) {
        if (field.name.includes('='))
          notes.push('curl cannot send a form field with “=” in its name.');
        lines.push(
          'fileName' in field
            ? `--form ${shell(`${field.name}=@${formFile(field.fileName)}`)}`
            : `--form-string ${shell(`${field.name}=${field.value}`)}`,
        );
      }
      break;
    case 'none':
  }
  return [`curl ${shell(url)}`, ...lines].join(' \\\n  ');
}

// JavaScript

const js = (text: string) =>
  JSON.stringify(text).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

/** The body as a JavaScript object, if that is exactly the same JSON. */
function asObject(text: string): string | undefined {
  if (!/^\s*[[{]/.test(text) || text.includes('__proto__')) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    const squeezed = (json: string) =>
      json.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (m) => (m.startsWith('"') ? m : ''));
    // Large numbers and repeated names would change.
    return squeezed(text) === JSON.stringify(value) ? JSON.stringify(value, null, 2) : undefined;
  } catch {
    return undefined;
  }
}

const isJsonType = (type: string) => /[/+]json\b/i.test(type);

/** What comes before the request, and the text for its body. */
function jsBody(request: PlainRequest): { imports: string[]; before: string[]; value?: string } {
  const { body } = request;
  switch (body.kind) {
    case 'none':
      return { imports: [], before: [] };
    case 'text':
      return { imports: [], before: [], value: js(body.text) };
    case 'file':
      return {
        imports: ["import { openAsBlob } from 'node:fs';"],
        before: [],
        value: `await openAsBlob(${js(body.fileName)})`,
      };
    case 'form': {
      const hasFile = body.fields.some((field) => 'fileName' in field);
      return {
        imports: hasFile ? ["import { openAsBlob } from 'node:fs';"] : [],
        before: [
          'const form = new FormData();',
          ...body.fields.map((field) =>
            'fileName' in field
              ? `form.append(${js(field.name)}, await openAsBlob(${js(field.fileName)}), ${js(field.fileName)});`
              : `form.append(${js(field.name)}, ${js(field.value)});`,
          ),
          '',
        ],
        value: 'form',
      };
    }
  }
}

const jsHeaders = (headers: readonly [string, string][]) =>
  `{\n${headers.map(([name, value]) => `    ${js(name)}: ${value},\n`).join('')}  }`;

function jsNotes({ verifyTls, headers }: PlainRequest, notes: string[]): void {
  if (!verifyTls) notes.push('This code always checks certificates, unlike your request.');
  if (headers.some(([name]) => /^(?:cookie|host)$/i.test(name))) {
    notes.push('Browsers do not allow code to set the Cookie and Host headers. Node.js does.');
  }
}

function fetchCode(request: PlainRequest, notes: string[]): string {
  const { method, url, basic, body, followRedirects } = request;
  const { imports, before, value } = jsBody(request);
  jsNotes(request, notes);
  if (value !== undefined && /^(?:GET|HEAD)$/i.test(method)) {
    notes.push(`fetch cannot send a body with ${method}, so this code will fail.`);
  }
  const headers = mergedHeaders(request).map(([n, v]): [string, string] => [n, js(v)]);
  if (basic) {
    const account = js(`${basic.username}:${basic.password}`);
    // btoa only takes single bytes.
    const isPlain = /^[\0-\x7f]*$/.test(account);
    const bytes = `String.fromCharCode(...new TextEncoder().encode(${account}))`;
    headers.push(['Authorization', `'Basic ' + btoa(${isPlain ? account : bytes})`]);
  }
  const object = body.kind === 'text' ? asObject(body.text) : undefined;
  const text = object === undefined ? value : `JSON.stringify(${indent(object, '  ')})`;
  const options = [
    `method: ${js(method)}`,
    ...(headers.length > 0 ? [`headers: ${jsHeaders(headers)}`] : []),
    ...(text === undefined ? [] : [`body: ${text}`]),
    ...(followRedirects ? [] : ["redirect: 'manual'"]),
  ];
  return [
    ...(imports.length > 0 ? [...imports, ''] : []),
    ...before,
    `const response = await fetch(${js(url)}, {`,
    ...options.map((option) => `  ${option},`),
    '});',
    '',
    'console.log(response.status, await response.text());',
  ].join('\n');
}

function axios(request: PlainRequest, notes: string[]): string {
  const { method, url, basic, body, followRedirects } = request;
  const { imports, before, value } = jsBody(request);
  jsNotes(request, notes);
  const headers = mergedHeaders(request).map(([n, v]): [string, string] => [n, js(v)]);
  const isJson = isJsonType(typeOf(request));
  const object = body.kind === 'text' && isJson ? asObject(body.text) : undefined;
  const options = [
    `method: ${js(method)}`,
    `url: ${js(url)}`,
    ...(headers.length > 0 ? [`headers: ${jsHeaders(headers)}`] : []),
    ...(basic
      ? [`auth: { username: ${js(basic.username)}, password: ${js(basic.password)} }`]
      : []),
    ...(value === undefined
      ? []
      : [`data: ${object === undefined ? value : indent(object, '  ')}`]),
    // Axios would otherwise turn text into JSON a second time.
    ...(body.kind === 'text' && isJson && object === undefined
      ? ['transformRequest: (data) => data']
      : []),
    ...(followRedirects ? [] : ['maxRedirects: 0']),
    // So that an error status can be read too.
    'validateStatus: () => true',
  ];
  return [
    "import axios from 'axios';",
    ...imports,
    '',
    ...before,
    'const response = await axios.request({',
    ...options.map((option) => `  ${option},`),
    '});',
    '',
    'console.log(response.status, response.data);',
  ].join('\n');
}

// Python

const py = (text: string) => JSON.stringify(text).replace(/\x7f/g, '\\x7f');
/** Text that is not ASCII has to be bytes, or Python refuses to send it. */
const pyBytes = (text: string, quoted = py(text)) =>
  /^[\0-\x7f]*$/.test(text) ? quoted : `${quoted}.encode("utf-8")`;

function python(request: PlainRequest): string {
  const { method, url, basic, body, followRedirects, verifyTls } = request;
  const options = [`${py(method)}`, `${py(url)}`];
  const headers = mergedHeaders(request);
  if (headers.length > 0) {
    const lines = headers.map(([n, v]) => `        ${py(n)}: ${pyBytes(v)},\n`).join('');
    options.push(`headers={\n${lines}    }`);
  }
  if (basic) options.push(`auth=(${pyBytes(basic.username)}, ${pyBytes(basic.password)})`);
  switch (body.kind) {
    case 'text': {
      const lines = body.text.match(/[^\n]*\n|[^\n]+$/g) ?? [''];
      const quoted =
        lines.length < 2
          ? py(body.text)
          : `(\n${lines.map((line) => `        ${py(line)}\n`).join('')}    )`;
      options.push(`data=${pyBytes(body.text, quoted)}`);
      break;
    }
    case 'file':
      options.push(`data=open(${py(body.fileName)}, "rb")`);
      break;
    case 'form': {
      // Fields without a file name go here too, so that the body is always multipart.
      const parts = body.fields.map((field) => {
        const value =
          'fileName' in field
            ? `(${py(field.fileName)}, open(${py(field.fileName)}, "rb"))`
            : `(None, ${pyBytes(field.value)})`;
        return `        (${py(field.name)}, ${value}),\n`;
      });
      options.push(`files=[\n${parts.join('')}    ]`);
      break;
    }
    case 'none':
  }
  if (!followRedirects) options.push('allow_redirects=False');
  if (!verifyTls) options.push('verify=False');
  return [
    'import requests',
    '',
    'response = requests.request(',
    ...options.map((option) => `    ${option},`),
    ')',
    '',
    'print(response.status_code, response.text)',
  ].join('\n');
}

// Go

/** Go does not allow this mark inside a source file. */
const goText = (text: string) => JSON.stringify(text).replace(/\uFEFF/g, '\\ufeff');
const goBody = (text: string) =>
  text.includes('\n') && !/[`\r\0\uFEFF]/.test(text) ? `\`${text}\`` : goText(text);

function go(request: PlainRequest): string {
  const { method, url, headers, basic, body, followRedirects, verifyTls } = request;
  const imports = new Set(['fmt', 'io', 'log', 'net/http']);
  const check = ['if err != nil {', '\tlog.Fatal(err)', '}'];
  const lines: string[] = [];
  let reader = 'nil';
  switch (body.kind) {
    case 'text':
      imports.add('strings');
      lines.push(`body := strings.NewReader(${goBody(body.text)})`);
      reader = 'body';
      break;
    case 'file':
      imports.add('os');
      lines.push(`body, err := os.Open(${goText(body.fileName)})`, ...check, 'defer body.Close()');
      reader = 'body';
      break;
    case 'form':
      imports.add('bytes').add('mime/multipart');
      lines.push('body := &bytes.Buffer{}', 'form := multipart.NewWriter(body)');
      for (const field of body.fields) {
        if ('fileName' in field) {
          imports.add('os');
          const name = goText(field.fileName);
          lines.push(
            '{',
            `\tfile, err := os.Open(${name})`,
            ...check.map((line) => `\t${line}`),
            '\tdefer file.Close()',
            `\tpart, err := form.CreateFormFile(${goText(field.name)}, ${name})`,
            ...check.map((line) => `\t${line}`),
            '\tif _, err := io.Copy(part, file); err != nil {',
            '\t\tlog.Fatal(err)',
            '\t}',
            '}',
          );
        } else {
          lines.push(
            `if err := form.WriteField(${goText(field.name)}, ${goText(field.value)}); err != nil {`,
            '\tlog.Fatal(err)',
            '}',
          );
        }
      }
      lines.push('if err := form.Close(); err != nil {', '\tlog.Fatal(err)', '}');
      reader = 'body';
      break;
    case 'none':
  }
  if (lines.length > 0) lines.push('');
  lines.push(`req, err := http.NewRequest(${goText(method)}, ${goText(url)}, ${reader})`, ...check);
  for (const [name, value] of headers) {
    lines.push(
      name.toLowerCase() === 'host'
        ? `req.Host = ${goText(value)}`
        : `req.Header.Add(${goText(name)}, ${goText(value)})`,
    );
  }
  if (body.kind === 'form')
    lines.push('req.Header.Set("Content-Type", form.FormDataContentType())');
  if (basic) lines.push(`req.SetBasicAuth(${goText(basic.username)}, ${goText(basic.password)})`);
  lines.push('', 'client := &http.Client{}');
  if (!verifyTls) {
    imports.add('crypto/tls');
    lines.push(
      'client.Transport = &http.Transport{',
      '\tTLSClientConfig: &tls.Config{InsecureSkipVerify: true},',
      '}',
    );
  }
  if (!followRedirects) {
    lines.push(
      'client.CheckRedirect = func(*http.Request, []*http.Request) error {',
      '\treturn http.ErrUseLastResponse',
      '}',
    );
  }
  lines.push(
    'res, err := client.Do(req)',
    ...check,
    'defer res.Body.Close()',
    'data, err := io.ReadAll(res.Body)',
    ...check,
    'fmt.Println(res.StatusCode, string(data))',
  );
  return [
    'package main',
    '',
    'import (',
    ...[...imports].sort().map((name) => `\t"${name}"`),
    ')',
    '',
    'func main() {',
    ...lines.map((line) => (line === '' ? '' : `\t${line}`)),
    '}',
  ].join('\n');
}

// PHP

const phpText = (text: string) => `'${text.replace(/[\\']/g, '\\$&')}'`;

function php(request: PlainRequest, notes: string[]): string {
  const { method, url, headers, basic, body, followRedirects, verifyTls } = request;
  const options = [
    `CURLOPT_URL => ${phpText(url)}`,
    'CURLOPT_RETURNTRANSFER => true',
    method === 'HEAD' && body.kind === 'none'
      ? 'CURLOPT_NOBODY => true'
      : `CURLOPT_CUSTOMREQUEST => ${phpText(method)}`,
  ];
  if (followRedirects) options.push('CURLOPT_FOLLOWLOCATION => true');
  if (!verifyTls) options.push('CURLOPT_SSL_VERIFYPEER => false', 'CURLOPT_SSL_VERIFYHOST => 0');
  if (basic) options.push(`CURLOPT_USERPWD => ${phpText(`${basic.username}:${basic.password}`)}`);
  if (headers.length > 0) {
    const lines = headers.map(
      ([n, v]) => `        ${phpText(v.trim() === '' ? `${n};` : `${n}: ${v}`)},\n`,
    );
    options.push(`CURLOPT_HTTPHEADER => [\n${lines.join('')}    ]`);
  }
  switch (body.kind) {
    case 'text':
      options.push(`CURLOPT_POSTFIELDS => ${phpText(body.text)}`);
      break;
    case 'file':
      options.push(`CURLOPT_POSTFIELDS => file_get_contents(${phpText(body.fileName)})`);
      break;
    case 'form': {
      const names = body.fields.map(({ name }) => name);
      const isUnique = new Set(names).size === names.length;
      const lines = body.fields.map((field) => ({
        name: field.name,
        value:
          'fileName' in field ? `new CURLFile(${phpText(field.fileName)})` : phpText(field.value),
      }));
      options.push(
        `CURLOPT_POSTFIELDS => [\n${lines.map((l) => `        ${phpText(l.name)} => ${l.value},\n`).join('')}    ]`,
      );
      if (!isUnique)
        notes.push('PHP keeps only the last of several form fields with the same name.');
      break;
    }
    case 'none':
  }
  return [
    '<?php',
    '',
    '$curl = curl_init();',
    'curl_setopt_array($curl, [',
    ...options.map((option) => `    ${option},`),
    ']);',
    '',
    '$response = curl_exec($curl);',
    'if ($response === false) {',
    '    throw new RuntimeException(curl_error($curl));',
    '}',
    'echo curl_getinfo($curl, CURLINFO_RESPONSE_CODE), PHP_EOL, $response;',
  ].join('\n');
}
