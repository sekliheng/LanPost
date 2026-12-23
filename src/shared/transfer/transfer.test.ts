import { describe, expect, it } from 'vitest';
import { emptyAuth } from '../auth.ts';
import { emptyConnections, emptyOutgoing } from '../realtime/request.ts';
import { emptyRequestData, newFormRow, newRow, type RequestData } from '../requests.ts';
import { writeBackup } from './backup.ts';
import { readCurl, splitCommand } from './curl.ts';
import { APP_NAME } from '../app.ts';
import { writeHtmlDocs } from './htmlDocs.ts';
import { toBase64 } from './postmanImport.ts';
import { writePostman } from './postmanExport.ts';
import { readImport } from './readImport.ts';
import { Report } from './report.ts';
import {
  newVariable,
  noScripts,
  requestsIn,
  secretText,
  type ProjectTree,
  type Secrets,
} from './tree.ts';

/** IDs are new each time, so they are replaced to compare the rest. */
const withoutIds = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'ID'));

function project(text: string) {
  const imported = readImport(text);
  if (imported.kind !== 'project') throw new Error(`This is a ${imported.kind}`);
  const all = [...requestsIn(imported.project.items)].map(({ request }) => request);
  return { ...imported, all, messages: imported.report.map((r) => r.message).join('\n') };
}

/** Uses every kind of body and auth. */
function sample(): { tree: ProjectTree; secrets: Secrets } {
  const secrets: Secrets = new Map();
  const request = (name: string, changes: Partial<RequestData>) => ({
    type: 'request' as const,
    id: crypto.randomUUID(),
    name,
    content: { ...emptyRequestData(), ...changes },
    scripts: noScripts,
    examples: [],
  });
  const file = { fileId: crypto.randomUUID(), fileName: 'a.png' };
  const list = {
    ...request('List', {
      url: '{{base}}/users/:id/x?debug&q=a%20b&empty=#top',
      params: [
        newRow('debug'),
        { ...newRow('off', '1'), enabled: false },
        { ...newRow('q', 'a%20b'), description: 'Search' },
        newRow('empty'),
      ],
      pathVariables: [{ key: 'id', value: '7', description: 'User' }],
      headers: [newRow('Accept', 'text/plain'), { ...newRow('X-Off', '1'), enabled: false }],
      description: 'Lists *users*',
      auth: { type: 'bearer', token: secretText('tok-secret-1', secrets) },
      settings: { timeoutMs: 30_000, followRedirects: false, verifyTls: false },
    }),
    scripts: { preRequest: 'let a = 1;\nlet b;', test: 'pm.test("x")' },
    examples: [
      {
        name: 'Good',
        request: { ...emptyRequestData(), url: 'http://localhost/x' },
        status: 200,
        statusText: 'OK',
        headers: [['Content-Type', 'text/plain'] as [string, string]],
        body: toBase64('héllo'),
      },
    ],
  };
  const tree: ProjectTree = {
    name: 'Shop',
    description: 'About',
    auth: { type: 'basic', username: 'ann', password: secretText('pw-secret-2', secrets) },
    scripts: { preRequest: '', test: 'let t;' },
    variables: [
      newVariable('base', 'http://localhost'),
      { ...newVariable('off', 'x'), enabled: false },
      newVariable('key', 'var-secret-3', true),
    ],
    environments: [{ name: 'Test', variables: [newVariable('base', 'http://test')] }],
    items: [
      {
        type: 'folder',
        name: 'Users',
        description: 'Folder',
        auth: { type: 'apikey', key: 'k', value: { text: '{{key}}', secretId: null }, in: 'query' },
        scripts: noScripts,
        items: [
          list,
          request('Form', {
            method: 'POST',
            body: {
              type: 'form-data',
              rows: [newFormRow('a', '1'), { ...newFormRow('f'), kind: 'file', file }],
            },
          }),
        ],
      },
      request('Encoded', { body: { type: 'urlencoded', rows: [newRow('a', '1')] } }),
      request('Raw', { body: { type: 'raw', language: 'xml', text: '<a/>' } }),
      request('Graph', { body: { type: 'graphql', query: '{ a }', variables: '{"b":1}' } }),
      request('Binary', { body: { type: 'binary', file } }),
      request('OAuth', {
        auth: {
          ...emptyAuth.oauth2,
          grant: 'authorization_code',
          tokenUrl: 'http://localhost/t',
          clientSecret: secretText('oauth-secret-4', secrets),
        },
      }),
      request('No auth', { auth: emptyAuth.none }),
    ],
    documents: [{ name: 'Guide', content: `[List](request:${list.id})` }],
  };
  return { tree, secrets };
}

/** What the app itself does before any export without secrets. */
const stripped = (tree: ProjectTree): ProjectTree => ({
  ...tree,
  variables: tree.variables.map((v) => ({ ...v, localValue: null })),
});
const planted = /tok-secret-1|pw-secret-2|var-secret-3|oauth-secret-4/;

describe('Postman', () => {
  it('comes back the same after export and import', () => {
    const { tree, secrets } = sample();
    const back = project(writePostman(tree, secrets, new Report()));
    // A collection has no place for these.
    const expected = { ...tree, environments: [], documents: [] };
    expect(withoutIds(back.project)).toEqual(withoutIds(expected));
    expect([...back.secrets.values()].sort()).toEqual([...secrets.values()].sort());
  });

  it('leaves secrets out and says what a collection cannot hold', () => {
    const { tree } = sample();
    const report = new Report();
    expect(writePostman(stripped(tree), new Map(), report)).not.toMatch(planted);
    const messages = report.entries().map((entry) => entry.message);
    expect(messages).toContain('Passwords and tokens.');
    expect(messages).toContain('Documents. Use a backup for these.');
    expect(messages).toContain('Environments. Use a backup for these.');
  });

  it('reads older ways to write things and reports what is lost', () => {
    const {
      project: tree,
      all,
      secrets,
      messages,
    } = project(
      JSON.stringify({
        info: {
          name: 'Old',
          schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        item: [
          { name: 'Text', request: 'http://localhost/{{$randomCity}}' },
          {
            name: ' ',
            request: {
              method: 'post',
              url: {
                protocol: 'https',
                host: ['a', 'test'],
                port: '8080',
                path: ['b', ':c'],
                variable: [{ key: 'c', value: '1' }, { key: 'gone' }],
              },
              header: 'X-One: 1\nX-Two: a:b',
              body: { mode: 'raw', raw: '{"a":1}' },
              auth: { type: 'digest', digest: [] },
              proxy: { host: 'x' },
            },
            protocolProfileBehavior: { strictSSL: false, tlsPreferServerCiphers: true },
            event: [{ listen: 'test', script: { exec: 'pm.sendRequest(1)' } }],
          },
          { name: 'Strange' },
          {
            name: 'Files',
            request: {
              url: 'http://localhost',
              body: {
                mode: 'formdata',
                formdata: [{ key: 'f', type: 'file', src: ['/Users/me/a.txt', 'C:\\b.txt'] }],
              },
              auth: { type: 'oauth2', oauth2: [{ key: 'accessToken', value: 'tok' }] },
            },
          },
        ],
        variable: [
          { key: 'bad{name', value: 'x' },
          { key: 'apiKey', value: 'abcdef' },
        ],
      }),
    );
    expect(all.map((r) => r.name)).toEqual(['Text', 'Untitled request', 'Files']);
    expect(all[1]?.content).toMatchObject({
      method: 'POST',
      url: 'https://a.test:8080/b/:c',
      pathVariables: [{ key: 'c', value: '1' }],
      headers: [
        { key: 'X-One', value: '1' },
        { key: 'X-Two', value: 'a:b' },
      ],
      body: { type: 'raw', language: 'json' },
      settings: { verifyTls: false },
      auth: { type: 'none' },
    });
    expect(all[1]?.scripts.test).toBe('pm.sendRequest(1)');
    expect(JSON.stringify(tree)).not.toMatch(/Users\/me|C:/);
    expect(all[2]?.content.body).toMatchObject({
      rows: [{ file: { fileName: 'a.txt' } }, { file: { fileName: 'b.txt' } }],
    });
    expect([...secrets.values()]).toEqual(['tok']);
    for (const part of [
      '$randomCity',
      'digest',
      '“proxy”',
      'tlsPreferServerCiphers',
      'does not work here',
      'neither a folder nor a request',
      '“gone”',
      '“a.txt”',
      'fixed token',
      'bad{name',
      '“apiKey” looks like',
    ]) {
      expect(messages).toContain(part);
    }
  });

  it('reads environments and global variables', () => {
    const values = [
      { key: 'a', value: '1', enabled: false },
      { key: 'b', value: 'hidden', type: 'secret' },
    ];
    expect(readImport(JSON.stringify({ name: 'Dev', values }))).toMatchObject({
      kind: 'environment',
      environment: {
        name: 'Dev',
        variables: [
          { key: 'a', value: '1', enabled: false },
          { key: 'b', value: '', isSecret: true, localValue: 'hidden' },
        ],
      },
    });
    const globals = { values, _postman_variable_scope: 'globals' };
    expect(readImport(JSON.stringify(globals)).kind).toBe('globals');
  });
});

describe('a backup', () => {
  it('comes back the same, with secrets if they were included', () => {
    const { tree, secrets } = sample();
    const back = project(writeBackup(tree, secrets, new Date()));
    expect(withoutIds(back.project)).toEqual(withoutIds(tree));
    expect([...back.secrets.values()].sort()).toEqual([...secrets.values()].sort());
    // A file must not be able to name a secret that is already on this computer.
    for (const id of secrets.keys()) expect(JSON.stringify(back.project)).not.toContain(id);
  });

  it('has no secrets otherwise', () => {
    const { tree } = sample();
    const text = writeBackup(stripped(tree), null, new Date());
    expect(text).not.toMatch(planted);
    expect(project(text).secrets.size).toBe(0);
  });

  it('refuses a file that was damaged or comes from a newer version', () => {
    const text = writeBackup(sample().tree, null, new Date());
    expect(() => readImport(text.replace('"version": 1', '"version": 3'))).toThrow('newer version');
    expect(() => readImport(text.replace('"method": "GET"', '"method": 5'))).toThrow('damaged');
    expect(() => readImport(text.slice(0, 900))).toThrow('not valid JSON');
  });
});

describe('a WebSocket request', () => {
  const live = () => {
    const { tree } = sample();
    const message = (name: string, text: string) => ({
      ...{ type: 'websocket' as const, id: crypto.randomUUID(), name },
      payload: { format: 'json' as const, text },
    });
    const messages = [message('Hello', '{"hi": 1}'), message('Login', '{"password":"hunter22"}')];
    const connection = { ...emptyConnections.websocket, subprotocols: 'chat.v1' };
    const content = { ...emptyRequestData('websocket'), url: 'ws://h/chat', messages, connection };
    const request = { type: 'request' as const, id: crypto.randomUUID(), name: 'Chat', content };
    const items = [...tree.items, { ...request, scripts: noScripts, examples: [] }];
    return stripped({ ...tree, items });
  };

  it('comes back from a backup, which older versions refuse', () => {
    const tree = live();
    const text = writeBackup(tree, null, new Date());
    expect(text).toContain('"version": 2');
    const { all } = project(text);
    expect(withoutIds(all.at(-1)?.content)).toEqual(
      withoutIds([...requestsIn(tree.items)].at(-1)?.request.content),
    );
  });

  it('is named as left out of a Postman collection', () => {
    const report = new Report();
    const text = writePostman(live(), sample().secrets, report);
    expect(text).not.toContain('ws://');
    expect(report.entries()).toContainEqual(
      expect.objectContaining({
        kind: 'skipped',
        message: expect.stringContaining('WebSocket') as string,
        places: ['Chat'],
      }),
    );
  });

  it('is in the HTML docs with its messages, except those with a secret', () => {
    const html = writeHtmlDocs(live());
    expect(html).toContain('<b>WS</b>');
    expect(html).toContain('chat.v1');
    expect(html).toContain('Message: Hello');
    expect(html).toContain('Message: Login');
    expect(html).not.toContain('hunter22');
  });
});

describe('a Socket.IO request', () => {
  const live = () => {
    const { tree } = sample();
    const event = (name: string, text: string) => ({
      ...{ type: 'socketio' as const, id: crypto.randomUUID(), name, event: name },
      args: [
        { format: 'text' as const, text: 'first' },
        { format: 'json' as const, text },
      ],
      ack: { enabled: true, timeoutSeconds: 7 },
    });
    const connection = {
      ...emptyConnections.socketio,
      ...{ version: 'v2' as const, namespace: '/chat' },
      authPayload: { text: '{"token": "{{token}}"}', secretId: null },
    };
    const listeners = [
      { type: 'socketio' as const, id: crypto.randomUUID(), event: 'news', enabled: false },
    ];
    const content = {
      ...{ ...emptyRequestData('socketio'), url: 'http://h', connection, listeners },
      messages: [event('join', '{"hi": 1}'), event('login', '{"password":"hunter22"}')],
    };
    const request = { type: 'request' as const, id: crypto.randomUUID(), name: 'Chat', content };
    const items = [...tree.items, { ...request, scripts: noScripts, examples: [] }];
    return stripped({ ...tree, items });
  };

  it('comes back from a backup', () => {
    const tree = live();
    const { all } = project(writeBackup(tree, null, new Date()));
    expect(withoutIds(all.at(-1)?.content)).toEqual(
      withoutIds([...requestsIn(tree.items)].at(-1)?.request.content),
    );
  });

  it('is named as left out of a Postman collection', () => {
    const report = new Report();
    expect(writePostman(live(), sample().secrets, report)).not.toContain('/chat');
    expect(report.entries()).toContainEqual(
      expect.objectContaining({
        kind: 'skipped',
        message: expect.stringContaining('Socket.IO') as string,
        places: ['Chat'],
      }),
    );
  });

  it('is in the HTML docs with its events and messages, but no secret', () => {
    const html = writeHtmlDocs(live());
    for (const part of ['<b>IO</b>', '/chat', 'news', 'Message: join', 'Message: login']) {
      expect(html).toContain(part);
    }
    expect(html).not.toContain('hunter22');
  });
});

describe('an MQTT request', () => {
  const live = () => {
    const { tree } = sample();
    const message = (name: string, text: string) => ({
      ...{ ...emptyOutgoing.mqtt, id: crypto.randomUUID(), name, topic: `home/${name}` },
      ...{ payload: { format: 'json' as const, text }, qos: 1 as const, retain: true },
      properties: {
        ...{ contentType: 'application/json', responseTopic: 'back', correlationData: 'c1' },
        ...{ expirySeconds: 30, user: [{ key: 'password', value: 'hunter33' }] },
      },
    });
    const payload = { format: 'text' as const, text: 'password=hunter44' };
    const connection = {
      ...emptyConnections.mqtt,
      ...{ version: '3.1.1' as const, clientId: 'fixed-id', sessionExpirySeconds: 9 },
      will: { enabled: true, topic: 'gone', payload, qos: 2 as const, retain: true },
    };
    const listener = {
      ...{ type: 'mqtt' as const, id: crypto.randomUUID(), topic: 'home/+/x', qos: 2 as const },
      ...{ enabled: true, color: 'red' as const, description: 'All <rooms>' },
    };
    const content = {
      ...{ ...emptyRequestData('mqtt'), url: 'mqtt://h', connection, listeners: [listener] },
      messages: [message('on', '{"hi": 1}'), message('login', '{"password":"hunter22"}')],
    };
    const request = { type: 'request' as const, id: crypto.randomUUID(), name: 'Lamp', content };
    const items = [...tree.items, { ...request, scripts: noScripts, examples: [] }];
    return stripped({ ...tree, items });
  };

  it('comes back from a backup', () => {
    const tree = live();
    const { all } = project(writeBackup(tree, null, new Date()));
    expect(withoutIds(all.at(-1)?.content)).toEqual(
      withoutIds([...requestsIn(tree.items)].at(-1)?.request.content),
    );
  });

  it('is named as left out of a Postman collection', () => {
    const report = new Report();
    expect(writePostman(live(), sample().secrets, report)).not.toContain('home/');
    expect(report.entries()).toContainEqual(
      expect.objectContaining({ kind: 'skipped', places: ['Lamp'] }),
    );
  });

  it('is in the HTML docs with its topics and messages, but no secret', () => {
    const html = writeHtmlDocs(live());
    for (const part of [
      ...['<b>MQ</b>', 'Version 3.1.1', 'fixed-id', 'home/+/x', 'All &#60;rooms&#62;'],
      ...['Message: on', 'home/on', 'QoS 1, retained', 'Last will', '30 seconds'],
    ]) {
      expect(html).toContain(part);
    }
    expect(html).not.toMatch(/hunter/);
  });
});

it('puts the logo into the docs, so that they need no other file', () => {
  const html = writeHtmlDocs(sample().tree);
  const [, logo = ''] = /<div class="logo"[^>]*>(.*?)<\/div>/s.exec(html) ?? [];
  expect(logo.match(/<svg /g)).toHaveLength(2);
  expect(logo).not.toMatch(/href|url\(|<image/);
  expect(html).toContain(`role="img" aria-label="${APP_NAME}"`);
});

it('reads a backup from before there were types', () => {
  const { tree } = sample();
  const text = writeBackup(stripped(tree), null, new Date());
  const old = JSON.stringify(
    JSON.parse(text, (key, value: unknown) =>
      ['connection', 'messages', 'listeners'].includes(key) ? undefined : value,
    ),
  );
  expect(text).toContain('"version": 1');
  expect(old).not.toMatch(/"connection"|"messages"|"listeners"/);
  expect(withoutIds(project(old).project)).toEqual(withoutIds(project(text).project));
});

describe('OpenAPI', () => {
  const yaml = `
openapi: 3.1.0
info: { title: Pets, version: '2', description: About pets }
servers:
  - { url: 'https://{region}.pets.test/v1/', description: Live, variables: { region: { default: eu, enum: [eu, us] } } }
  - { url: /local }
security: [{ key: [] }]
tags: [{ name: Pets, description: All pets }]
paths:
  /pets/{petId}/files/{name}.{ext}:
    parameters: [{ $ref: '#/components/parameters/PetId' }]
    get:
      summary: Read a file
      tags: [Pets, Files]
      security: []
      parameters:
        - { name: name, in: path, required: true, schema: { type: string } }
        - { name: ext, in: path, required: true, example: png }
        - { name: tag, in: query, schema: { type: array }, example: [a, b] }
        - { name: size, in: query, required: true, schema: { default: 5 } }
        - { name: X-Trace, in: header, schema: { enum: [on, off] } }
        - { name: sid, in: cookie, required: true, example: s1 }
      responses:
        '200': { description: Fine, content: { application/json: { example: { ok: true } } } }
        default: { description: Bad }
  /pets:
    post:
      operationId: addPet
      requestBody:
        content:
          application/json: { schema: { $ref: '#/components/schemas/Pet' } }
          application/xml: {}
      callbacks: { done: {} }
    put:
      requestBody: { $ref: 'other.yaml#/Body' }
components:
  parameters:
    PetId: { name: petId, in: path, required: true, schema: { type: integer, example: 3 } }
  securitySchemes:
    key: { type: apiKey, name: X-Key, in: header }
  schemas:
    Pet:
      type: object
      properties:
        id: { type: integer, readOnly: true }
        name: { type: string }
        parent: { $ref: '#/components/schemas/Pet' }
        tags: { type: array, items: { type: string, enum: [red] } }
        born: { allOf: [{ type: string, format: date }] }
`;

  it('makes requests, environments, auth and examples', () => {
    const { project: tree, all, messages } = project(yaml);
    expect(tree).toMatchObject({
      name: 'Pets',
      description: 'About pets\n\nVersion 2',
      auth: { type: 'apikey', key: 'X-Key', value: { text: '{{key}}' }, in: 'header' },
      items: [{ type: 'folder', name: 'Pets', description: 'All pets' }, { name: 'addPet' }, {}],
      environments: [
        { name: 'Live', variables: [{ key: 'baseUrl', value: 'https://eu.pets.test/v1' }] },
        { variables: [{ value: 'http://localhost/local' }] },
      ],
    });
    expect(tree.variables.map((v) => [v.key, v.value, v.isSecret])).toEqual([
      ['baseUrl', 'https://eu.pets.test/v1', false],
      ['key', '', true],
      ['ext', 'png', false],
    ]);
    const [read, add] = all;
    expect(read?.content).toMatchObject({
      method: 'GET',
      url: '{{baseUrl}}/pets/:petId/files/:name.{{ext}}?size=5',
      pathVariables: [
        { key: 'petId', value: '3' },
        { key: 'name', value: '' },
      ],
      params: [
        { key: 'tag', value: 'a', enabled: false },
        { key: 'tag', value: 'b', enabled: false },
        { key: 'size', value: '5', enabled: true },
      ],
      headers: [
        { key: 'X-Trace', value: 'on', enabled: false },
        { key: 'Cookie', value: 'sid=s1' },
      ],
      auth: { type: 'none' },
    });
    expect(read?.examples).toMatchObject([{ name: 'Fine', status: 200 }]);
    const body = add?.content.body;
    const pet: unknown = body?.type === 'raw' && JSON.parse(body.text);
    expect(pet).toMatchObject({
      name: 'text',
      parent: { name: 'text' },
      tags: ['red'],
      born: '2025-01-31',
    });
    expect(pet).not.toHaveProperty('id');
    for (const part of [
      'Callbacks',
      'application/xml',
      'other.yaml',
      'several tags',
      '“region” = eu',
      'Schemas',
    ]) {
      expect(messages).toContain(part);
    }
  });

  it('refuses version 2, broken YAML and text that multiplies itself', () => {
    expect(() => readImport('swagger: "2.0"')).toThrow('version 2.0');
    expect(() => readImport('a: [1, 2\nb: 3')).toThrow(/Line \d+/);
    const bomb = [
      'a0: &a0 [x, x]',
      ...Array.from({ length: 30 }, (_, i) => `a${i + 1}: &a${i + 1} [*a${i}, *a${i}]`),
    ].join('\n');
    expect(() => readImport(bomb)).toThrow('repeats itself');
  });
});

it.each([
  ['', 'empty'],
  ['{"a":', 'not valid JSON'],
  ['{"a":1}', 'not something'],
  ['[1]', 'not something'],
  ['just text', 'not something'],
  ['{"info":{"schema":"https://x/collection/v2.0.0/c.json"},"item":[]}', 'format 2.0.0'],
])('explains why %j cannot be imported', (text, message) => {
  expect(() => readImport(text)).toThrow(message);
});

describe('cURL', () => {
  const read = (command: string) => {
    const secrets: Secrets = new Map();
    const report = new Report();
    const request = readCurl(command, secrets, report);
    return {
      ...request,
      secrets,
      messages: report
        .entries()
        .map((e) => e.message)
        .join('\n'),
    };
  };
  const pairs = (rows: readonly { key: string; value: string }[]) =>
    rows.map((r) => [r.key, r.value]);

  it('splits words like a shell', () => {
    expect(
      splitCommand(String.raw`curl 'a b'"c \"$" d\ e $'\x41\u00e9\n\'' \
 -x "" # note`).words,
    ).toEqual(['curl', 'a bc "$', 'd e', "Aé\n'", '-x', '']);
    expect(splitCommand('curl a | jq .').rest).toBe('| jq .');
    expect(splitCommand('curl a 2>/dev/null').words).toEqual(['curl', 'a']);
    expect(splitCommand('curl ^"a?b=1^&c=^%^20^" ^\n -H ^"x: ^\\^"y^\\^"^"').words).toEqual([
      'curl',
      'a?b=1&c=%20',
      '-H',
      'x: "y"',
    ]);
  });

  it('reads a command copied from a browser', () => {
    const request = read(`curl 'https://a.test/x?y=1' \\
  -H 'authorization: Bearer abc.def' -H 'content-type: application/json' \\
  -b 'sid=1' --data-raw '{"it":"it'\\''s"}' --compressed`);
    expect(request).toMatchObject({
      method: 'POST',
      url: 'https://a.test/x?y=1',
      auth: { type: 'bearer' },
      body: { type: 'raw', language: 'json', text: `{"it":"it's"}` },
    });
    expect(pairs(request.params)).toEqual([['y', '1']]);
    expect(pairs(request.headers)).toEqual([['Cookie', 'sid=1']]);
    expect([...request.secrets.values()]).toEqual(['abc.def']);
    expect(request.messages).toBe('');
  });

  it('reads forms, files, short options and settings', () => {
    const form = read(`curl -skXPUT -u ann:p:w localhost:1/a -d a=1+2 -d 'b=%26' -m 1.5`);
    expect(form).toMatchObject({
      method: 'PUT',
      auth: { type: 'basic', username: 'ann' },
      settings: { verifyTls: false, timeoutMs: 1500 },
    });
    expect(form.body.type === 'urlencoded' && pairs(form.body.rows)).toEqual([
      ['a', '1 2'],
      ['b', '&'],
    ]);
    expect([...form.secrets.values()]).toEqual(['p:w']);
    expect(read('curl -G localhost -d a=1 --data-urlencode "q=x y"').url).toBe(
      'localhost?a=1&q=x%20y',
    );
    const multipart = read(
      `curl localhost -F 'f=@"/tmp/a b.txt";type=text/plain' -F x=@y.bin -F 'z=1'`,
    );
    expect(multipart.body).toMatchObject({
      rows: [
        { key: 'f', file: { fileName: 'a b.txt' } },
        { file: { fileName: 'y.bin' } },
        { value: '1' },
      ],
    });
    expect(multipart.messages).toContain('“a b.txt”');
    expect(read('curl -I localhost').method).toBe('HEAD');
    expect(read('curl localhost --data-binary @x.json').body).toMatchObject({ type: 'binary' });
    expect(pairs(read(`curl localhost -d 'plain text'`).headers)).toEqual([
      ['Content-Type', 'application/x-www-form-urlencoded'],
    ]);
    expect(read('curl localhost --proxy http://p --new-thing').messages).toMatch(
      /--proxy[^]*--new-thing/,
    );
  });

  it('explains what is wrong', () => {
    expect(() => read(`curl 'http://a`)).toThrow('never closed');
    expect(() => read('curl -X')).toThrow('needs a value');
    expect(() => read('curl -s')).toThrow('no URL');
    expect(() => read('wget a')).toThrow('not a cURL command');
  });
});

describe('HTML docs', () => {
  it('needs nothing from outside, runs nothing and shows no secret', () => {
    const { tree } = sample();
    const attack = `"><script>alert(1)</script><img src=x onerror=alert(1)>`;
    const html = writeHtmlDocs({
      ...stripped(tree),
      name: attack,
      description: `${attack} ![i](https://e.test/i.png)`,
    });
    expect(html).not.toMatch(planted);
    expect(html).not.toMatch(/<(?:script|img|iframe|link)\b/i);
    expect(html).toContain("default-src 'none'");
    const [list] = requestsIn(tree.items);
    expect(html).toContain(`href="#request-${list?.request.id}"`);
    expect(html).toContain(`id="request-${list?.request.id}"`);
    expect(html).toContain('Example: Good (200 OK)');
    expect(html).toContain('héllo');
  });
});
