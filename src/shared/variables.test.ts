import { describe, expect, it } from 'vitest';
import { emptyRequest, newRow } from './requests.ts';
import { Resolver } from './resolveRequest.ts';
import { variablesInScope, VariableSet, type Scopes, type VariableValue } from './variables.ts';

const scope = (values: Record<string, string>): Map<string, VariableValue> =>
  new Map(Object.entries(values).map(([key, value]) => [key, { value, isSecret: false }]));

describe('resolving variables', () => {
  it('uses script, data, environment, project and global values, in that order', () => {
    const order = ['local', 'data', 'environment', 'project', 'global'] as const;
    for (const [index, name] of order.entries()) {
      const scopes: Scopes = Object.fromEntries(
        order.slice(index).map((lower) => [lower, scope({ x: lower })]),
      );
      expect(new VariableSet(scopes).resolve('{{x}}').text).toBe(name);
      expect(new VariableSet(scopes).find('x')?.scope).toBe(name);
    }
    expect(new VariableSet({}).resolve('{{x}}').text).toBe('{{x}}');
  });

  it('fills in variables inside values, and allows spaces around names', () => {
    const set = new VariableSet({
      environment: scope({ host: 'h:{{port}}', port: '80', 'my name': 'n' }),
      project: scope({ base: 'http://{{ host }}' }),
    });
    expect(set.resolve('{{base}}/{{ my name }}')).toEqual({
      text: 'http://h:80/n',
      problems: [],
      secrets: [],
    });
  });

  it('reports undefined names, secrets without a value and loops, once each', () => {
    const set = new VariableSet({
      global: new Map([
        ...scope({ a: '{{b}}', b: '{{a}}', self: 'x{{self}}' }),
        ['token', { value: undefined, isSecret: true }],
      ]),
    });
    expect(set.resolve('{{no}}{{no}}{{token}}')).toMatchObject({
      text: '{{no}}{{no}}{{token}}',
      problems: [
        { name: 'no', kind: 'undefined' },
        { name: 'token', kind: 'no-value' },
      ],
    });
    expect(set.resolve('{{a}}').problems).toEqual([{ name: 'a', kind: 'loop' }]);
    expect(set.resolve('{{self}}').problems).toEqual([{ name: 'self', kind: 'loop' }]);
  });

  it('stops values that would grow without end', () => {
    const doubling = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`v${i}`, `{{v${i + 1}}}{{v${i + 1}}}`]),
    );
    const { problems } = new VariableSet({ global: scope(doubling) }).resolve('{{v0}}');
    expect(problems.some((p) => p.kind === 'loop')).toBe(true);
  });

  it('makes dynamic values, new each time', () => {
    const set = new VariableSet({});
    const [a, b] = set.resolve('{{$guid}} {{$guid}}').text.split(' ');
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
    expect(Number(set.resolve('{{$timestamp}}').text)).toBeCloseTo(Date.now() / 1000, -1);
    expect(Number(set.resolve('{{$randomInt}}').text)).toBeLessThanOrEqual(1000);
    expect(set.resolve('{{$nope}}').problems).toHaveLength(1);
  });

  it('lists the secrets that were used, whole', () => {
    const set = new VariableSet({
      project: new Map([
        ...scope({ user: 'u' }),
        ['token', { value: 't-{{user}}', isSecret: true }],
        ['unused', { value: 'z', isSecret: true }],
      ]),
    });
    expect(set.resolve('{{user}} {{token}}').secrets).toEqual(['t-u']);
  });
});

it('picks the enabled variables of one project and environment', () => {
  const variable = (id: string, changes: object) => ({
    ...{ id, scope: 'project' as const, projectId: 'p', environmentId: null, key: id },
    ...{ isSecret: false, enabled: true },
    ...changes,
  });
  const list = [
    variable('mine', {}),
    variable('off', { enabled: false }),
    variable('other', { projectId: 'q' }),
    variable('env', { scope: 'environment', environmentId: 'e' }),
    variable('env2', { scope: 'environment', environmentId: 'f' }),
    variable('all', { scope: 'global', projectId: null }),
  ];
  const ids = (projectId: string | null, environmentId: string | null) =>
    variablesInScope(list, { projectId, environmentId }).map((v) => v.id);
  expect(ids('p', 'e')).toEqual(['mine', 'env', 'all']);
  expect(ids(null, null)).toEqual(['all']);
});

describe('filling in a request', () => {
  const resolver = () =>
    new Resolver(
      new VariableSet({
        global: scope({ base: 'http://h/v1', q: 'a&b=c+d#e', n: 'Name', j: '{"a":1}' }),
      }),
    );

  it('keeps a value inside its query param', () => {
    expect(resolver().url('{{base}}?key=1&{{n}}={{q}}&bare#{{q}}')).toBe(
      'http://h/v1?key=1&Name=a%26b=c%2Bd%23e&bare#{{q}}',
    );
  });

  it('works in every part, and skips rows that are off', () => {
    const fill = resolver();
    const result = fill.request({
      ...emptyRequest(),
      url: 'http://h/:id',
      pathVariables: [{ key: 'id', value: '{{n}}', description: '' }],
      headers: [newRow('X-{{n}}', '{{q}}'), { ...newRow('Off', '{{missing}}'), enabled: false }],
      body: { type: 'raw', language: 'json', text: '{{j}} {{unknown}}' },
    });
    expect(result.pathVariables[0]?.value).toBe('Name');
    expect(result.headers).toMatchObject([{ key: 'X-Name', value: 'a&b=c+d#e' }]);
    expect(result.body).toMatchObject({ text: '{"a":1} {{unknown}}' });
    expect(fill.problems).toEqual([]);
  });
});
