import { APP_NAME } from '../app.ts';
import darkLogo from '../assets/logo-dark-background.svg?raw';
import lightLogo from '../assets/logo-light-background.svg?raw';
import { authLabels, type Auth } from '../auth.ts';
import { hasSecretText, looksSecret } from '../findSecrets.ts';
import { renderMarkdown } from '../markdown.ts';
import {
  formatLabels,
  mqttVersionLabels,
  socketioVersionLabels,
  transportLabels,
  type Connection,
  type Listener,
  type Payload,
  type SavedMessage,
} from '../realtime/request.ts';
import { cssColors, methodColorName } from '../colors.ts';
import { badgeOf, type RequestData } from '../requests.ts';
import { writeCode } from './code.ts';
import { plainRequest } from './plainRequest.ts';
import { textFromBase64 } from './postmanImport.ts';
import {
  requestsIn,
  type ProjectTree,
  type TreeExample,
  type TreeItem,
  type TreeRequest,
  type TreeVariable,
} from './tree.ts';

const MAX_BODY = 20_000;

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const code = (text: string) => `<code>${escape(text)}</code>`;
const badge = (content: RequestData) => {
  const text = badgeOf(content);
  return `<b style="color:var(--${methodColorName(text)})">${escape(text)}</b>`;
};
const block = (text: string) =>
  `<pre><code>${escape(text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n… (cut short)` : text)}</code></pre>`;

/**
 * One page that needs nothing else: no script, no font, no other file. Expects a tree without the
 * values of secrets.
 */
export function writeHtmlDocs(tree: ProjectTree): string {
  const writer = new DocsWriter(tree);
  return writer.page();
}

class DocsWriter {
  readonly #tree: ProjectTree;
  readonly #requests: ReadonlySet<string>;
  #next = 0;

  constructor(tree: ProjectTree) {
    this.#tree = tree;
    this.#requests = new Set([...requestsIn(tree.items)].map(({ request }) => request.id));
  }

  page(): string {
    const { name, description, auth, variables, environments, documents, items } = this.#tree;
    const pages = documents.map((d, i) => ({ ...d, anchor: `page-${i + 1}` }));
    const menu: string[] = [];
    const sections = this.#items(items, auth, 2, menu);
    const nav = [
      ...pages.map((page) => `<li><a href="#${page.anchor}">${escape(page.name)}</a></li>`),
      ...menu,
    ];
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${escape(APP_NAME)}">
<title>${escape(name)}</title>
<style>${style}</style>
</head>
<body>
<nav aria-label="Contents"><strong><a href="#top">${escape(name)}</a></strong><ul>${nav.join('\n')}</ul>${logo}</nav>
<main id="top">
<h1>${escape(name)}</h1>
${this.#markdown(description)}
${auth.type === 'none' || auth.type === 'inherit' ? '' : `<p>Auth: ${describeAuth(auth)}</p>`}
${variableTable('Variables', variables)}
${environments.map((e) => variableTable(`Environment: ${e.name}`, e.variables)).join('')}
${pages.map((p) => `<section id="${p.anchor}"><h2>${escape(p.name)}</h2>${this.#markdown(p.content)}</section>`).join('\n')}
${sections}
</main>
</body>
</html>
`;
  }

  #markdown(text: string): string {
    if (text.trim() === '') return '';
    // HTML in the text is escaped, so an attribute like this can only come from a link.
    return renderMarkdown(text, (id) => this.#requests.has(id)).replace(
      /href="request:([0-9a-f-]{36})"/gi,
      (_all, id: string) => `href="#request-${id.toLowerCase()}"`,
    );
  }

  #items(items: readonly TreeItem[], parentAuth: Auth, level: number, menu: string[]): string {
    return items
      .map((item) => {
        const own = item.type === 'request' ? item.content.auth : item.auth;
        const auth = own.type === 'inherit' ? parentAuth : own;
        const tag = `h${Math.min(level, 6)}`;
        if (item.type === 'request') {
          menu.push(
            `<li><a href="#request-${item.id}">${badge(item.content)} ${escape(item.name)}</a></li>`,
          );
          return this.#request(item, auth, tag);
        }
        const anchor = `folder-${++this.#next}`;
        const inner: string[] = [];
        const contents = this.#items(item.items, auth, level + 1, inner);
        menu.push(
          `<li><a href="#${anchor}">${escape(item.name)}</a><ul>${inner.join('\n')}</ul></li>`,
        );
        return `<section id="${anchor}"><${tag}>${escape(item.name)}</${tag}>${this.#markdown(item.description)}${contents}</section>`;
      })
      .join('\n');
  }

  #request({ id, name, content, examples }: TreeRequest, auth: Auth, tag: string): string {
    const { url, description, params, pathVariables, headers, body } = content;
    const { connection, listeners, messages } = content;
    const parts = [
      `<${tag}>${escape(name)}</${tag}>`,
      `<p class="address">${badge(content)} ${code(url)}</p>`,
      this.#markdown(description),
      `<p>Auth: ${describeAuth(auth)}</p>`,
      table(
        'Path variables',
        ['Name', 'Example', 'Description'],
        pathVariables.map((v) => [code(v.key), code(v.value), escape(v.description)]),
      ),
      rowTable('Query params', params),
      rowTable('Headers', headers),
      bodyPart(body),
      ...(connection.type === 'http'
        ? [codePart(content, auth)]
        : [connectionPart(connection), listenersPart(listeners)]),
      ...messages.map(messagePart),
      ...examples.map(examplePart),
    ];
    return `<article id="request-${id}">${parts.filter((part) => part !== '').join('\n')}</article>`;
  }
}

function describeAuth(auth: Auth): string {
  const label = escape(authLabels[auth.type]);
  switch (auth.type) {
    case 'apikey':
      return `${label}, ${auth.in === 'header' ? 'in the header' : 'in the query param'} ${code(auth.key)}`;
    case 'oauth2':
      return `${label}${auth.scope === '' ? '' : `, scope ${code(auth.scope)}`}`;
    default:
      return label;
  }
}

function table(title: string, head: readonly string[], rows: readonly string[][]): string {
  if (rows.length === 0) return '';
  const cells = (tag: string, row: readonly string[]) =>
    `<tr>${row.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
  return `<table><caption>${escape(title)}</caption><thead>${cells('th', head)}</thead><tbody>${rows.map((row) => cells('td', row)).join('')}</tbody></table>`;
}

function rowTable(
  title: string,
  rows: readonly { key: string; value: string; enabled: boolean; description: string }[],
): string {
  return table(
    title,
    ['Name', 'Example', 'Description'],
    rows
      .filter(({ key }) => key !== '')
      .map(({ key, value, enabled, description }) => [
        code(key) + (enabled ? '' : ' <small>optional</small>'),
        code(value),
        escape(description),
      ]),
  );
}

const variableTable = (title: string, variables: readonly TreeVariable[]) =>
  table(
    title,
    ['Name', 'Value'],
    variables
      .filter(({ key }) => key !== '')
      .map(({ key, value, isSecret }) => [
        code(key),
        isSecret || looksSecret(key, value) ? '<small>secret, not shown</small>' : code(value),
      ]),
  );

function bodyPart(body: RequestData['body']): string {
  switch (body.type) {
    case 'none':
      return '';
    case 'raw':
      return body.text === '' ? '' : `<h6>Body</h6>${block(body.text)}`;
    case 'graphql':
      return `<h6>GraphQL query</h6>${block(body.query)}${body.variables.trim() === '' ? '' : `<h6>GraphQL variables</h6>${block(body.variables)}`}`;
    case 'urlencoded':
      return rowTable('Form fields', body.rows);
    case 'form-data':
      return rowTable(
        'Form fields',
        body.rows.map((row) => ({
          ...row,
          value: row.kind === 'file' ? `(file) ${row.file?.fileName ?? ''}`.trim() : row.value,
        })),
      );
    case 'binary':
      return `<p>Body: the contents of a file${body.file ? `, such as ${code(body.file.fileName)}` : ''}</p>`;
  }
}

function connectionPart(connection: Exclude<Connection, { type: 'http' }>): string {
  if (connection.type === 'websocket') {
    const names = connection.subprotocols.trim();
    return names === '' ? '' : `<p>Subprotocols: ${code(names)}</p>`;
  }
  if (connection.type === 'mqtt') {
    const { version, clientId, clean, keepAliveSeconds, will } = connection;
    return [
      `<p>MQTT: ${escape(mqttVersionLabels[version])}</p>`,
      `<p>Client ID: ${clientId.trim() === '' ? 'any, but each client needs its own' : code(clientId)}</p>`,
      `<p>Clean start: ${clean ? 'yes' : 'no'}. Keep alive: ${keepAliveSeconds} seconds.</p>`,
      ...(will.enabled
        ? [
            `<h6>Last will: ${code(will.topic)} (QoS ${will.qos}${will.retain ? ', retained' : ''})</h6>`,
            payloadPart(will.payload),
          ]
        : []),
    ].join('');
  }
  const { version, namespace, path, transports, authPayload } = connection;
  const payload = version === 'v2' ? '' : authPayload.text.trim();
  return [
    `<p>Socket.IO client: ${escape(socketioVersionLabels[version])}</p>`,
    namespace.trim() === '' ? '' : `<p>Namespace: ${code(namespace)}</p>`,
    `<p>Handshake path: ${code(path)}</p>`,
    `<p>Transports: ${escape(transportLabels[transports])}</p>`,
    payload === '' ? '' : `<h6>Auth payload, without its values</h6>${block(payload)}`,
  ].join('');
}

const listenersPart = (listeners: readonly Listener[]): string =>
  table(
    'Events from the server',
    ['Name'],
    listeners.flatMap((l) => (l.type === 'socketio' && l.event.trim() ? [[code(l.event)]] : [])),
  ) +
  table(
    'Subscriptions',
    ['Topic', 'QoS', 'Description'],
    listeners.flatMap((l) =>
      l.type === 'mqtt' && l.topic.trim()
        ? [[code(l.topic), String(l.qos), escape(l.description)]]
        : [],
    ),
  );

function messagePart(message: SavedMessage): string {
  const title = (rest: string) => `<h6>Message: ${escape(message.name)}${rest}</h6>`;
  if (message.type === 'websocket') {
    const { payload } = message;
    return title(` (${escape(formatLabels[payload.format])})`) + payloadPart(payload);
  }
  if (message.type === 'mqtt') {
    const { topic, payload, qos, retain, properties } = message;
    const { contentType, responseTopic, correlationData, expirySeconds, user } = properties;
    const rows = [
      ['Content type', contentType],
      ['Response topic', responseTopic],
      ['Correlation data', correlationData],
      ['Expires after', expirySeconds === 0 ? '' : `${expirySeconds} seconds`],
      ...user.map(({ key, value }) => [key, looksSecret(key, value) ? '(secret)' : value]),
    ].filter(([, value]) => value !== '');
    return [
      title(` (${escape(formatLabels[payload.format])})`),
      `<p>Topic: ${code(topic)}, QoS ${qos}${retain ? ', retained' : ''}</p>`,
      table(
        'Properties',
        ['Name', 'Value'],
        rows.map((row) => row.map(code)),
      ),
      payloadPart(payload),
    ].join('');
  }
  const { event, args, ack } = message;
  return [
    title(''),
    `<p>Event: ${code(event)}${ack.enabled ? ', with an acknowledgement' : ''}</p>`,
    ...args.map(
      (payload, i) =>
        `<p>Argument ${i + 1} (${escape(formatLabels[payload.format])})</p>${payloadPart(payload)}`,
    ),
  ].join('');
}

function payloadPart(payload: Payload): string {
  if (payload.format === 'file') {
    return `<p>The contents of a file${payload.file ? `, such as ${code(payload.file.fileName)}` : ''}</p>`;
  }
  const isSecret = hasSecretText(payload.text);
  return isSecret ? '<p>It holds a secret, so it is not shown.</p>' : block(payload.text);
}

function codePart(content: RequestData, auth: Auth): string {
  try {
    const placeholder = (secret: { text: string }, what: string) => secret.text || `{{${what}}}`;
    const { plain } = plainRequest(content, auth, placeholder);
    return `<details><summary>cURL</summary>${block(writeCode('curl', plain).code)}</details>`;
  } catch {
    // Without a usable URL there is no command to show.
    return '';
  }
}

function examplePart({ name, status, statusText, headers, body }: TreeExample): string {
  const text = textFromBase64(body);
  const list = headers.map(([key, value]) => [code(key), code(value)]);
  return `<details><summary>Example: ${escape(name)} (${status}${statusText === '' ? '' : ` ${escape(statusText)}`})</summary>${table('Response headers', ['Name', 'Value'], list)}${
    text === undefined
      ? '<p>The body is not text.</p>'
      : text === ''
        ? '<p>The body is empty.</p>'
        : block(text)
  }</details>`;
}

// Written into the page, so it shows without a connection. One of the two is hidden.
const logo = `<div class="logo" role="img" aria-label="${escape(APP_NAME)}">${lightLogo.trim()}${darkLogo.trim()}</div>`;

const style = `
${cssColors(['canvas', 'panel', 'line', 'ink', 'muted', 'brand', 'success', 'warning', 'info', 'patch', 'delete', 'live'])}
*{box-sizing:border-box}
body{margin:0;display:flex;font:15px/1.55 system-ui,sans-serif;color:var(--ink);background:var(--canvas)}
:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
nav{position:sticky;top:0;height:100vh;width:280px;flex:none;overflow:auto;padding:20px;border-right:1px solid var(--line);background:var(--panel);font-size:13px}
nav ul{list-style:none;margin:6px 0;padding-left:12px}nav>ul{padding:0}nav li{margin:4px 0;overflow-wrap:anywhere}nav a{color:inherit;text-decoration:none}nav a:hover{text-decoration:underline}nav b{font-size:11px}
nav .logo{margin:28px 0 8px}.logo svg{display:block;height:20px}.logo svg+svg{display:none}
@media(prefers-color-scheme:dark){.logo svg{display:none}.logo svg+svg{display:block}}
main{flex:1;min-width:0;max-width:900px;padding:32px 40px 80px}
h1,h2,h3,h4,h5,h6{line-height:1.3;margin:1.6em 0 .5em}h1{margin-top:0}h6{font-size:13px;color:var(--muted)}
a{color:var(--brand)}
article{border-top:1px solid var(--line);margin-top:28px}
code,pre{font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
pre{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:12px;overflow:auto;white-space:pre-wrap}
table{border-collapse:collapse;width:100%;margin:12px 0}caption{text-align:left;font-weight:600;font-size:13px;color:var(--muted);padding:4px 0}
th,td{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{background:var(--panel);font-size:13px}
summary{cursor:pointer;margin:8px 0}small{color:var(--muted)}
.align-right{text-align:right}.align-center{text-align:center}
@media(max-width:800px){body{display:block}nav{position:static;width:auto;height:auto;border:0}main{padding:20px}}
@media print{nav{display:none}}
`;
