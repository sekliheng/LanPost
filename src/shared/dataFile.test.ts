import { describe, expect, it } from 'vitest';
import { readDataFile } from './dataFile.ts';
import { writeResults, type RunResult } from './runner.ts';
import { hasSecretInScript } from './findSecrets.ts';
import { unsupportedCalls } from './scripts.ts';

const csv = (text: string) => readDataFile(text, false).rows;

describe('data files', () => {
  it('reads CSV as spreadsheets write it', () => {
    expect(csv('\uFEFFid,name\r\n1,"Rex, the ""dog"""\r\n2,"two\nlines"\r\n\r\n3\r\n')).toEqual([
      { id: '1', name: 'Rex, the "dog"' },
      { id: '2', name: 'two\nlines' },
      { id: '3', name: '' },
    ]);
    expect(csv('a;b\n1,5;2')).toEqual([{ a: '1,5', b: '2' }]);
    expect(csv('"a;x"\tb\n1\t2')).toEqual([{ 'a;x': '1', b: '2' }]);
    expect(csv('__proto__,b\n1,2')[0]).toHaveProperty('b', '2');
  });

  it('keeps the types in JSON', () => {
    const { columns, rows } = readDataFile('[{"a":1},{"b":[true]}]', true);
    expect(columns).toEqual(['a', 'b']);
    expect(rows).toEqual([{ a: 1 }, { b: [true] }]);
  });

  it('says what is wrong', () => {
    const problems: [string, boolean, string][] = [
      ['', false, 'no rows'],
      ['a,b\n1,2,3', false, 'Line 2 has 3 values'],
      ['a,a\n1,2', false, 'twice'],
      ['a,\n1,2', false, 'no name'],
      ['a\n"1', false, 'never closed'],
      ['{"a":1}', true, 'has to be a list'],
      ['[1]', true, 'Item 1'],
      ['[', true, 'not valid JSON'],
    ];
    for (const [text, isJson, message] of problems) {
      expect(() => readDataFile(text, isJson), text).toThrow(message);
    }
  });
});

describe('results', () => {
  const result: RunResult = {
    ...{ index: 0, iteration: 1, requestId: crypto.randomUUID(), name: '=1+1', path: ['A', 'B'] },
    ...{ method: 'GET', url: 'http://h/', status: 200, statusText: 'OK', timeMs: 1.6, size: 2 },
    ...{ error: null, isFailed: true, skipped: null },
    report: {
      tests: [
        { name: 'a', status: 'passed', message: '', source: 's' },
        { name: 'b', status: 'failed', message: 'say "no"', source: 's' },
      ],
      logs: [],
      errors: [],
    },
  };
  const run = { name: 'Shop', startedAt: 0, state: 'done', results: [result] } as const;

  it('are written as CSV that is safe in a spreadsheet', () => {
    const [, row] = writeResults(run, 'csv').split('\r\n');
    expect(row).toBe('1,A / B,\'=1+1,GET,http://h/,200,2,2,Failed,1,1,"b: say ""no"""');
  });

  it('are written as JSON with a summary', () => {
    expect(JSON.parse(writeResults(run, 'json'))).toMatchObject({
      summary: { requests: 1, failedRequests: 1, tests: { passed: 1, failed: 1 } },
      results: [{ name: '=1+1', passed: false }],
    });
  });
});

describe('checking scripts', () => {
  it('finds secrets typed into code', () => {
    for (const source of [
      `const token = 'abcd1234';`,
      `pm.environment.set("api_key", "abcd1234")`,
      `headers['password'] = \`abcd1234\``,
      `x({ clientSecret: 'abcd1234' })`,
      `// ghp_${'a'.repeat(36)}`,
    ]) {
      expect(hasSecretInScript(source), source).toBe(true);
    }
    for (const source of [
      `const token = pm.environment.get('token');`,
      `pm.environment.set('token', pm.response.json().token);`,
      `pm.environment.set('token', '{{other}}')`,
      `const name = 'abcd1234';`,
    ]) {
      expect(hasSecretInScript(source), source).toBe(false);
    }
  });

  it('lists calls that do not work here', () => {
    expect(unsupportedCalls(`pm.sendRequest('x'); const _tests = 1; require('a')`)).toEqual([
      'pm.sendRequest',
      'require',
    ]);
    expect(unsupportedCalls(`pm.test('a', () => {})`)).toEqual([]);
  });
});
