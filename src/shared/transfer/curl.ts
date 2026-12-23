import { emptyAuth } from '../auth.ts';
import {
  emptyRequest,
  newFormRow,
  newRow,
  type Body,
  type FormRow,
  type RawLanguage,
  type RequestContent,
} from '../requests.ts';
import { paramsFromUrl, pathVariablesFromUrl } from '../url.ts';
import { ImportError, Report } from './report.ts';
import { fileNameOf, secretText, type Secrets } from './tree.ts';

export const isCurl = (text: string): boolean => /^\s*(?:\$\s+)?curl(?:\.exe)?\s/i.test(text);

const escapes: Record<string, string> = {
  ...{ n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' },
  ...{ '\\': '\\', "'": "'", '"': '"', '?': '?' },
};

/** Reads $'…', the way shells write text with special characters. */
function readAnsi(text: string, from: number): { value: string; end: number } {
  let value = '';
  let i = from;
  // Bytes such as \xc3\xa9 are one character together.
  let bytes: number[] = [];
  const flush = () => {
    if (bytes.length > 0) value += new TextDecoder().decode(Uint8Array.from(bytes));
    bytes = [];
  };
  while (i < text.length && text[i] !== "'") {
    if (text[i] !== '\\') {
      flush();
      value += text[i++];
      continue;
    }
    const rest = text.slice(i + 1, i + 10);
    const byte = /^x([0-9a-f]{1,2})/i.exec(rest) ?? /^([0-7]{1,3})/.exec(rest);
    const unicode = /^u([0-9a-f]{1,4})|^U([0-9a-f]{1,8})/i.exec(rest);
    if (byte) {
      bytes.push(parseInt(byte[1] ?? '', rest.startsWith('x') ? 16 : 8) & 0xff);
      i += 1 + byte[0].length;
      continue;
    }
    flush();
    if (unicode) {
      const code = parseInt(unicode[1] ?? unicode[2] ?? '', 16);
      // Half of a pair stays as it is, and joins the other half.
      value +=
        code > 0xffff && code <= 0x10ffff ? String.fromCodePoint(code) : String.fromCharCode(code);
      i += 1 + unicode[0].length;
      continue;
    }
    const next = text[i + 1] ?? '';
    value += escapes[next] ?? `\\${next}`;
    i += 2;
  }
  flush();
  if (i >= text.length) throw new ImportError('A quote in this command is never closed.');
  return { value, end: i + 1 };
}

/** Splits a command the way a shell does. Stops where another command starts. */
export function splitCommand(source: string): { words: string[]; rest: string } {
  // Commands copied for Windows put "^" before special characters.
  const isWindows = /\^\r?\n|\^"/.test(source);
  const text = (
    isWindows
      ? source.replace(/\^(\r?\n|[\s\S])/g, (_all, c: string) => (/\n/.test(c) ? ' ' : c))
      : source
  ).trim();
  const words: string[] = [];
  let word: string | undefined;
  let i = 0;
  while (i < text.length) {
    const c = text[i] ?? '';
    if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
      // Without "\" at the end of the line, the next line is another command.
      if (c === '\n' && !isWindows && words.length > 0) {
        return { words, rest: text.slice(i).trim() };
      }
      i++;
    } else if (c === '\\' && !isWindows) {
      const next = /^\r?\n/.exec(text.slice(i + 1));
      if (next) i += 1 + next[0].length;
      else {
        word = (word ?? '') + (text[i + 1] ?? '');
        i += 2;
      }
    } else if (c === "'" && !isWindows) {
      const end = text.indexOf("'", i + 1);
      if (end < 0) throw new ImportError('A quote in this command is never closed.');
      word = (word ?? '') + text.slice(i + 1, end);
      i = end + 1;
    } else if (c === '$' && text[i + 1] === "'" && !isWindows) {
      const { value, end } = readAnsi(text, i + 2);
      word = (word ?? '') + value;
      i = end;
    } else if (c === '"') {
      word ??= '';
      i++;
      while (i < text.length && text[i] !== '"') {
        const next = text[i + 1] ?? '';
        const isEscape = text[i] === '\\' && (isWindows ? /["\\]/ : /["\\$`\n]/).test(next);
        if (isEscape && next !== '\n') word += next;
        else if (!isEscape) word += text[i];
        i += isEscape ? 2 : 1;
      }
      if (i >= text.length) throw new ImportError('A quote in this command is never closed.');
      i++;
    } else if (word === undefined && c === '#') {
      return { words, rest: '' };
    } else if (/[|;&<>]/.test(c) && !isWindows) {
      // Digits before ">" name an output, as in "2>/dev/null".
      if (word !== undefined && !(/[<>]/.test(c) && /^\d$/.test(word))) words.push(word);
      return { words, rest: text.slice(i).trim() };
    } else {
      word = (word ?? '') + c;
      i++;
    }
  }
  if (word !== undefined) words.push(word);
  return { words, rest: '' };
}

/** Options that take a value, by the name used below. */
const withValue: Record<string, string> = {
  ...{ '-X': 'method', '--request': 'method', '-H': 'header', '--header': 'header' },
  ...{ '-d': 'data', '--data': 'data', '--data-ascii': 'data', '--data-binary': 'binary' },
  ...{ '--data-raw': 'raw', '--data-urlencode': 'encode', '--json': 'json' },
  ...{ '-F': 'form', '--form': 'form', '--form-string': 'formText' },
  ...{ '-u': 'user', '--user': 'user', '-A': 'agent', '--user-agent': 'agent' },
  ...{ '-e': 'referer', '--referer': 'referer', '-b': 'cookie', '--cookie': 'cookie' },
  ...{ '--url': 'url', '-m': 'time', '--max-time': 'time', '-T': 'upload' },
  ...{ '--upload-file': 'upload', '--oauth2-bearer': 'bearer', '--url-query': 'query' },
};
/** Options that only change what curl prints, or that this app always does. */
const harmless = new Set(
  '-s --silent -S --show-error -v --verbose -i --include --show-headers -f --fail --fail-with-body -L --location --compressed -# --progress-bar --no-progress-meter -N --no-buffer --basic --globoff -g --http1.1 --path-as-is -q --disable'.split(
    ' ',
  ),
);
/** Options with a value that have no place here. The value has to be skipped as well. */
const unsupported = new Set(
  '-o --output -w --write-out -x --proxy -U --proxy-user --connect-timeout -c --cookie-jar -E --cert --key --cacert --capath --cert-type --key-type --pass -r --range -D --dump-header --resolve --connect-to --interface --retry --retry-delay --retry-max-time --max-redirs --limit-rate -K --config -C --continue-at --ciphers --tls-max --unix-socket --noproxy --aws-sigv4 --dns-servers --local-port --keepalive-time --stderr --trace --trace-ascii -z --time-cond -y --speed-time -Y --speed-limit --output-dir --socks5 --socks5-hostname --pinnedpubkey --proto --expect100-timeout'.split(
    ' ',
  ),
);

type Given = { option: string; value: string }[];

function readOptions(words: readonly string[], report: Report) {
  const given: Given = [];
  const flags = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? '';
    const value = () => {
      const next = words[++i];
      if (next === undefined) throw new ImportError(`“${word}” needs a value after it.`);
      return next;
    };
    if (word === '--') continue;
    if (!word.startsWith('-') || word === '-') {
      given.push({ option: 'url', value: word });
      continue;
    }
    // Short options can be written together, as in "-sXPOST".
    const parts = word.startsWith('--') ? [word] : [...word.slice(1)].map((c) => `-${c}`);
    for (const [index, part] of parts.entries()) {
      const option = withValue[part];
      const joined = word.startsWith('--') ? '' : word.slice(index + 2);
      if (option !== undefined || unsupported.has(part)) {
        const text = joined === '' ? value() : joined;
        if (option === undefined) report.skipped(`The option ${part}.`);
        else given.push({ option, value: text });
        break;
      }
      if (['-G', '--get', '-I', '--head', '-k', '--insecure'].includes(part)) flags.add(part);
      else if (!harmless.has(part)) report.skipped(`The option ${part}.`);
    }
  }
  return { given, has: (...names: string[]) => names.some((name) => flags.has(name)) };
}

const contentTypes: [RegExp, RawLanguage][] = [
  [/[/+]json$/, 'json'],
  [/[/+]xml$/, 'xml'],
  [/^text\/html$/, 'html'],
  [/javascript$/, 'javascript'],
];
/** What the app sends by itself for each kind of text. */
const ownTypes: Record<RawLanguage, string> = {
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  text: 'text/plain',
  javascript: 'application/javascript',
};

const FORM_TYPE = 'application/x-www-form-urlencoded';

const decodeForm = (text: string) => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
};

/** Form fields, or undefined if the text does not look like a form. */
function formRows(text: string) {
  if (text === '' || /[\s{}<>"]/.test(text.replace(/\{\{[^{}]*\}\}/g, ''))) return undefined;
  return text.split('&').flatMap((pair) => {
    if (pair === '') return [];
    const equals = pair.indexOf('=');
    const [key, value] = equals < 0 ? [pair, ''] : [pair.slice(0, equals), pair.slice(equals + 1)];
    return [newRow(decodeForm(key), decodeForm(value))];
  });
}

/** Turns a curl command into a request. Nothing is run. */
export function readCurl(source: string, secrets: Secrets, report: Report): RequestContent {
  const { words, rest } = splitCommand(source.replace(/^\s*\$\s+/, ''));
  if (!/^curl(?:\.exe)?$/i.test(words[0] ?? '')) {
    throw new ImportError('This is not a cURL command. It should start with “curl”.');
  }
  if (rest !== '') report.skipped('Everything after the first command.', rest.slice(0, 80));
  const { given, has: hasFlag } = readOptions(words.slice(1), report);
  const all = (option: string) => given.filter((g) => g.option === option).map((g) => g.value);
  const last = (option: string) => all(option).at(-1);

  const [first, ...others] = all('url');
  if (first === undefined) throw new ImportError('This command has no URL.');
  for (const url of others) report.skipped('More than one URL. Only the first was used.', url);

  const request = emptyRequest();
  const headers = all('header').flatMap((line) => {
    const colon = line.indexOf(':');
    if (colon > 0) {
      const value = line.slice(colon + 1).trim();
      // "Name:" removes a header that curl would add.
      return value === '' ? [] : [newRow(line.slice(0, colon).trim(), value)];
    }
    if (line.endsWith(';')) return [newRow(line.slice(0, -1).trim())];
    report.skipped('A header that is not written as “Name: value”.', line.slice(0, 80));
    return [];
  });
  const headerNamed = (name: string) => headers.findIndex((h) => h.key.toLowerCase() === name);
  const addHeader = (name: string, value: string | undefined) => {
    if (value !== undefined && headerNamed(name.toLowerCase()) < 0) {
      headers.push(newRow(name, value));
    }
  };
  addHeader('User-Agent', last('agent'));
  addHeader('Referer', last('referer')?.replace(/;auto$/, ''));
  const cookies = all('cookie');
  if (cookies.some((cookie) => !cookie.includes('='))) {
    report.skipped('Cookies kept in a file.');
  }
  const typed = cookies.filter((cookie) => cookie.includes('='));
  if (typed.length > 0) addHeader('Cookie', typed.join('; '));

  let url = first;
  const isGet = hasFlag('-G', '--get');
  const body = readBody(given, headers, report);
  for (const query of all('query')) url += `${url.includes('?') ? '&' : '?'}${query}`;
  if (isGet && body.text !== '') url += `${url.includes('?') ? '&' : '?'}${body.text}`;
  request.url = url;
  request.params = paramsFromUrl(url, []);
  request.pathVariables = pathVariablesFromUrl(url, []);
  if (!isGet) request.body = body.body;

  const fallback = hasFlag('-I', '--head')
    ? 'HEAD'
    : last('upload') !== undefined
      ? 'PUT'
      : request.body.type !== 'none'
        ? 'POST'
        : 'GET';
  request.method = (last('method') ?? fallback).toUpperCase();

  const user = last('user');
  const bearer = last('bearer');
  const authorization = headerNamed('authorization');
  const inHeader = headers[authorization]?.value ?? '';
  const token = bearer ?? /^bearer\s+(\S+)$/i.exec(inHeader)?.[1];
  const basic = /^basic\s+([\w+/]+=*)$/i.exec(inHeader)?.[1];
  const account = user ?? (basic === undefined ? undefined : decodeBasic(basic));
  if (token !== undefined) {
    request.auth = { type: 'bearer', token: secretText(token, secrets) };
  } else if (account !== undefined) {
    const colon = account.indexOf(':');
    if (colon < 0) report.todo('Enter the password in the Auth tab. curl would ask for it.');
    request.auth = {
      type: 'basic',
      username: colon < 0 ? account : account.slice(0, colon),
      password: secretText(colon < 0 ? '' : account.slice(colon + 1), secrets),
    };
  } else {
    // The command says all there is, so a project's auth must not be added to it.
    request.auth = emptyAuth.none;
  }
  if (request.auth.type !== 'none' && authorization >= 0) headers.splice(authorization, 1);

  request.headers = headers;
  const seconds = Number(last('time'));
  request.settings = {
    ...request.settings,
    ...(hasFlag('-k', '--insecure') && { verifyTls: false }),
    ...(seconds > 0 && seconds < 86_400 && { timeoutMs: Math.round(seconds * 1000) }),
  };
  return request;
}

function decodeBasic(encoded: string): string | undefined {
  try {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.includes(':') ? text : undefined;
  } catch {
    return undefined;
  }
}

function readBody(
  given: Given,
  headers: RequestContent['headers'],
  report: Report,
): { body: Body; text: string } {
  const file = (path: string) => {
    const fileName = fileNameOf(path);
    report.todo(`Choose the file “${fileName}”. The command only names it.`);
    return { fileId: crypto.randomUUID(), fileName };
  };

  const upload = given.findLast((g) => g.option === 'upload');
  if (upload) return { body: { type: 'binary', file: file(upload.value) }, text: '' };

  const form = given.filter((g) => g.option === 'form' || g.option === 'formText');
  if (form.length > 0) {
    const type = headers.findIndex((h) => h.key.toLowerCase() === 'content-type');
    // It would lack the boundary that the app adds.
    if (type >= 0) headers.splice(type, 1);
    const rows = form.map(({ option, value }): FormRow => {
      const equals = value.indexOf('=');
      const key = value.slice(0, Math.max(equals, 0));
      let content = value.slice(equals + 1);
      if (option === 'formText') return newFormRow(key, content);
      const quoted = /^([@<]?)"((?:[^"\\]|\\.)*)"/.exec(content);
      const details = quoted ? content.slice(quoted[0].length) : (/;.*$/.exec(content)?.[0] ?? '');
      if (/;\s*(?:type|filename|headers|encoder)=/.test(details)) {
        report.skipped('The type or file name given for a single form field.', key);
        content = content.slice(0, content.length - details.length);
      }
      if (quoted) content = quoted[1] + (quoted[2] ?? '').replace(/\\(["\\])/g, '$1');
      if (!/^[@<]/.test(content)) return newFormRow(key, content);
      return { ...newFormRow(key), kind: 'file', file: file(content.slice(1)) };
    });
    return { body: { type: 'form-data', rows }, text: '' };
  }

  const parts = given.filter((g) => ['data', 'raw', 'binary', 'encode', 'json'].includes(g.option));
  if (parts.length === 0) return { body: { type: 'none' }, text: '' };
  const isJson = parts.some((g) => g.option === 'json');
  const fromFile = parts.find((g) =>
    g.option === 'encode' ? /^[^=]*@/.test(g.value) : g.option !== 'raw' && g.value.startsWith('@'),
  );
  const position = headers.findIndex((h) => h.key.toLowerCase() === 'content-type');
  const typed = headers[position]?.value;
  const contentType = typed?.split(';')[0]?.trim().toLowerCase();
  if (fromFile) {
    if (parts.length > 1) report.skipped('Body text next to a file. Only the file is sent.');
    if (typed === undefined)
      headers.push(newRow('Content-Type', isJson ? ownTypes.json : FORM_TYPE));
    const path = fromFile.value.slice(fromFile.value.indexOf('@') + 1);
    return { body: { type: 'binary', file: file(path) }, text: '' };
  }

  const encodePart = (value: string) => {
    const equals = value.indexOf('=');
    if (equals < 0) return encodeURIComponent(value);
    const name = value.slice(0, equals);
    return `${name === '' ? '' : `${name}=`}${encodeURIComponent(value.slice(equals + 1))}`;
  };
  const text = parts
    .map(({ option, value }) => (option === 'encode' ? encodePart(value) : value))
    .join(isJson ? '' : '&');

  if (!isJson && (contentType === undefined || contentType === FORM_TYPE)) {
    const rows = formRows(text);
    if (rows) {
      if (typed?.toLowerCase() === FORM_TYPE) headers.splice(position, 1);
      return { body: { type: 'urlencoded', rows }, text };
    }
  }
  const language: RawLanguage = isJson
    ? 'json'
    : (contentTypes.find(([pattern]) => pattern.test(contentType ?? ''))?.[1] ??
      (/^\s*[[{]/.test(text) ? 'json' : 'text'));
  if (typed?.toLowerCase() === ownTypes[language]) headers.splice(position, 1);
  // curl calls any text a form unless it is told otherwise.
  else if (typed === undefined && !isJson) headers.push(newRow('Content-Type', FORM_TYPE));
  return { body: { type: 'raw', language, text }, text };
}
