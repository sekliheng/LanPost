import { describe, expect, it } from 'vitest';
import type { ScriptInput } from '../../shared/scripts.ts';
import { runInSandbox } from './sandbox.ts';

const input = (source: string, changes: Partial<ScriptInput> = {}): ScriptInput => ({
  kind: 'preRequest',
  source,
  info: { requestName: 'List', requestId: null, iteration: 0, iterationCount: 1 },
  environmentName: 'Test',
  variables: {
    local: [],
    data: [['n', 5]],
    environment: [
      ['a', 'env'],
      ['base', 'http://h/{{b}}'],
    ],
    project: [
      ['a', 'project'],
      ['b', 'B'],
    ],
    global: [['g', 'global']],
  },
  request: {
    method: 'GET',
    url: 'http://h:1/x?q=1#f',
    headers: [['Accept', '*/*']],
    body: { mode: 'raw', raw: '{"a":1}' },
  },
  response: null,
  ...changes,
});
const response = {
  status: 201,
  statusText: 'Created',
  headers: [['Content-Type', 'application/json']] as const,
  timeMs: 12,
  size: 20,
  body: '{"name":"Rex","list":[1,2],"deep":{"x":null}}',
};
const pre = (source: string) => runInSandbox(input(source));
const test = (source: string, changes: Partial<typeof response> = {}) =>
  runInSandbox(input(source, { kind: 'test', response: { ...response, ...changes } }));
/** What the script logged last, as JSON. */
const valueOf = async (expression: string): Promise<unknown> => {
  const { logs, error } = await pre(`console.log(JSON.stringify([${expression}]))`);
  if (error) throw new Error(error.message);
  return (JSON.parse(logs[0]?.text ?? '[]') as unknown[])[0];
};

describe('variables in scripts', () => {
  it('are found by priority and filled in', async () => {
    expect(await valueOf(`pm.variables.get('a')`)).toBe('env');
    expect(await valueOf(`pm.variables.get('n')`)).toBe(5);
    expect(await valueOf(`pm.collectionVariables.get('a')`)).toBe('project');
    expect(await valueOf(`pm.variables.replaceIn('{{base}}/{{none}}')`)).toBe(
      'http://h/B/{{none}}',
    );
    expect(await valueOf(`pm.variables.replaceIn('{{$guid}}')`)).toMatch(/^[\da-f-]{36}$/);
    expect(await valueOf(`(pm.variables.set('a', 1), pm.variables.get('a'))`)).toBe('1');
    expect(await valueOf(`pm.environment.name`)).toBe('Test');
  });

  it('report each change in order', async () => {
    const { changes } = await pre(`
      pm.environment.set('token', { a: 1 });
      pm.environment.unset('a');
      pm.environment.unset('not there');
      pm.globals.set('__proto__', 'x');`);
    expect(changes).toEqual([
      { scope: 'environment', key: 'token', value: '{"a":1}' },
      { scope: 'environment', key: 'a', value: null },
      { scope: 'global', key: '__proto__', value: 'x' },
    ]);
  });

  it('cannot be saved where there is no place for them', async () => {
    const variables = { ...input('').variables, environment: null };
    const { error } = await runInSandbox(input(`\npm.environment.set('a', 1)`, { variables }));
    expect(error).toMatchObject({ message: expect.stringContaining('No environment'), line: 2 });
  });
});

describe('the request in scripts', () => {
  it('can be changed before it is sent', async () => {
    const { request, error } = await pre(`
      pm.request.method = 'POST';
      pm.request.headers.upsert({ key: 'accept', value: 'a/b' });
      pm.request.addHeader({ key: 'X', value: 1 });
      pm.request.url.query.add({ key: 'r', value: '2' });
      pm.request.removeQueryParams('q');
      pm.request.body.raw = 'new';`);
    expect(error).toBeNull();
    expect(request).toEqual({
      method: 'POST',
      url: 'http://h:1/x?r=2#f',
      headers: [
        ['accept', 'a/b'],
        ['X', '1'],
      ],
      body: { raw: 'new' },
    });
    expect((await pre('pm.request.url = "http://new"')).request?.url).toBe('http://new');
    expect((await pre('pm.request.headers.get("ACCEPT")')).request).toBeNull();
  });

  it('cannot be changed after', async () => {
    for (const change of [
      `pm.request.method = 'X'`,
      `pm.request.headers.add({key:'a',value:'b'})`,
    ]) {
      expect((await test(change)).error?.message).toContain('sent already');
    }
  });

  it('can be read in parts', async () => {
    expect(await valueOf('pm.request.url.getHost()')).toBe('h');
    expect(await valueOf('pm.request.url.getPathWithQuery()')).toBe('/x?q=1');
    expect(await valueOf('JSON.parse(pm.request.body.raw).a')).toBe(1);
  });
});

describe('tests', () => {
  it('pass, fail and are skipped', async () => {
    const { tests, error } = await test(`
      pm.test('status', () => pm.response.to.have.status(201));
      pm.test('wrong', () => pm.expect(pm.response.json().name).to.eql('Bo'));
      pm.test.skip('later');
      pm.test('waits', async () => { await null; pm.expect(1).to.equal(1); });
      pm.test('waits and fails', async () => { await null; throw new Error('no'); });
      pm.test('calls back', (done) => done());
      pm.test('never ends', () => new Promise(() => {}));`);
    expect(error).toBeNull();
    expect(tests.map(({ name, status }) => [name, status])).toEqual([
      ['status', 'passed'],
      ['wrong', 'failed'],
      ['later', 'skipped'],
      ['waits', 'passed'],
      ['waits and fails', 'failed'],
      ['calls back', 'passed'],
      ['never ends', 'failed'],
    ]);
    expect(tests[1]?.message).toMatch(/'Rex'.*'Bo'/);
    expect(tests[6]?.message).toContain('did not finish');
  });

  it('know what Postman scripts often use', async () => {
    const passing = [
      `pm.response.to.be.success`,
      `pm.response.to.be.ok`,
      `pm.response.to.be.json`,
      `pm.response.to.not.be.error`,
      `pm.response.to.have.header('content-type', 'application/json')`,
      `pm.response.to.have.jsonBody('list[1]', 2)`,
      `pm.response.to.have.jsonBody('deep.x')`,
      `pm.response.to.have.responseTime.below(100)`,
      `pm.response.to.have.body(/Rex/)`,
      `pm.expect(pm.response.code).to.be.oneOf([200, 201])`,
      `pm.expect(pm.response.json()).to.have.property('list').that.is.an('array').with.lengthOf(2)`,
      `pm.expect(pm.response.json().list).to.include.members([2])`,
      `pm.expect(pm.response.headers.get('Content-Type')).to.include('json')`,
      `pm.expect(pm.response.responseTime).to.be.within(1, 50)`,
      `pm.expect(() => { throw new TypeError('x') }).to.throw('x')`,
      `pm.expect(true).to.be.ok`,
      `pm.expect(btoa('aé')).to.equal('Yek=');pm.expect(atob('Yek=')).to.equal('aé')`,
    ];
    const run = (list: string[]) =>
      test(list.map((line, i) => `pm.test('${i}', () => { ${line} });`).join('\n'));
    const { tests } = await run(passing);
    expect(tests.filter(({ status }) => status !== 'passed')).toEqual([]);
    const failing = [
      `pm.response.to.have.status(200)`,
      `pm.response.to.be.error`,
      `pm.response.to.have.header('X-None')`,
      `pm.response.to.have.jsonBody('name', 'Bo')`,
      `pm.response.to.have.nothing`,
    ];
    expect((await run(failing)).tests.map(({ status }) => status)).toEqual(
      failing.map(() => 'failed'),
    );
  });

  it('say clearly what is not supported', async () => {
    const calls: [string, string][] = [
      [`pm.sendRequest('http://x')`, 'no network access'],
      [`pm.response.nothing`, 'pm.response.nothing is not supported'],
      [`require('lodash')`, 'cannot load packages'],
      [`setTimeout(() => {}, 1)`, 'cannot wait'],
      [`postman.setNextRequest('x')`, 'Use pm instead'],
      [`tests['a'] = true`, 'Use pm.test instead'],
      [`pm.environment.fetch()`, 'pm.environment.fetch is not supported'],
      [`pm.response.json()`, 'too large'],
    ];
    for (const [source, message] of calls) {
      const { error } = await runInSandbox(
        input(source, { kind: 'test', response: { ...response, body: null } }),
      );
      expect(error?.message, source).toContain(message);
    }
    expect((await pre('pm.response.code')).error?.message).toContain('test script');
    // A script can still use these names for its own things.
    expect((await pre('const _ = 1; let tests = {}; tests.a = _;')).error).toBeNull();
  });

  it('report where a script went wrong', async () => {
    expect((await pre('let a = 1;\na.b.c();')).error).toMatchObject({ line: 2 });
    expect((await pre('let a = ;')).error?.message).toContain('SyntaxError');
    const { logs, error } = await pre('console.log("before"); nope();');
    expect(logs).toEqual([{ level: 'log', text: 'before' }]);
    expect(error?.message).toContain('nope');
  });
});

describe('the sandbox', () => {
  const quick = { timeMs: 300, memoryMb: 32 };

  it('stops scripts that do not end, and keeps what they said', async () => {
    const loops = [
      'while (true) {}',
      'try { while (true) {} } catch {} finally { while (true) {} }',
      'const again = () => Promise.resolve().then(again); again();',
      'await new Promise(() => {}); while (true) {}',
      '/(a+)+$/.test("a".repeat(40) + "b")',
    ];
    for (const loop of loops) {
      const started = performance.now();
      const { logs, error } = await runInSandbox(input(`console.log(1); ${loop}`), quick);
      expect(logs).toEqual([{ level: 'log', text: '1' }]);
      // One that only waits for something that never comes is simply over.
      if (!loop.startsWith('await')) expect(error?.message, loop).toContain('too long');
      expect(performance.now() - started).toBeLessThan(2_000);
    }
  });

  it.each([
    'const a = []; while (true) a.push(new Array(1e5).fill(1.5));',
    '"x".repeat(5e8)',
    '(function f() { f(); })()',
    '(function f() { [1].map(f); })()',
    'JSON.parse("[".repeat(1e5))',
    'for (let i = 0; i < 20000; i++) pm.globals.set("k" + i, i);',
    'let s = "x"; while (s.length < 2e6) s += s; pm.globals.set("a", s);',
  ])(
    'limits memory, recursion and output: %s',
    async (source) => {
      const { error } = await runInSandbox(input(source), { timeMs: 3_000, memoryMb: 32 });
      expect(error).not.toBeNull();
      // The next script is not affected.
      expect((await pre('console.log("fine")')).logs[0]?.text).toBe('fine');
      // Longer than usual, as a script may use all of its time on a busy computer.
    },
    15_000,
  );

  it('does not count the time it takes to start the engine', async () => {
    const { error, logs } = await runInSandbox(input('console.log("ran")'), {
      ...{ timeMs: 5, memoryMb: 32 },
    });
    expect(error).toBeNull();
    expect(logs[0]?.text).toBe('ran');
  });

  it('explains endless recursion', async () => {
    const { error } = await pre('const f = () => f() + 1;\nf();');
    expect(error?.message).toBe('The script calls itself too many times.');
  });

  it('keeps a limited number of messages', async () => {
    const { logs } = await pre('for (let i = 0; i < 2e4; i++) console.log("x".repeat(20000));');
    expect(logs).toHaveLength(1_001);
    expect(logs[0]?.text).toHaveLength(10_000);
  });

  it('gives no way out to the app, and none from one script to the next', async () => {
    const names = ['process', 'Buffer', 'module', 'global', 'window', 'std', 'os', 'chai'];
    for (const name of names) expect(await valueOf(`typeof ${name}`), name).toBe('undefined');
    const escapes = [
      `(() => {}).constructor('return typeof process')()`,
      `pm.test.constructor.constructor('return typeof process')()`,
      `(0, eval)('typeof process')`,
      `pm.request.headers.all().constructor.constructor('return typeof process')()`,
    ];
    for (const source of escapes) expect(await valueOf(source), source).toBe('undefined');
    expect((await pre(`await import('node:fs')`)).error).not.toBeNull();

    await pre('globalThis.left = 1; Object.prototype.left = 1; Array.prototype.map = null;');
    expect(await valueOf('typeof left')).toBe('undefined');
    expect(({} as Record<string, unknown>)['left']).toBeUndefined();
  });

  it('checks what comes out, even if a script tampers with it', async () => {
    const { error, tests } = await pre(
      `Array.prototype.toJSON = () => 'broken'; pm.test('a', () => {});`,
    );
    expect(tests).toEqual([]);
    expect(error).not.toBeNull();
  });
});
