import { describe, expect, it } from 'vitest';
import { newRow, type Row } from './requests.ts';
import {
  paramsFromUrl,
  pathVariableNames,
  pathVariablesFromUrl,
  resolveUrl,
  urlWithParams,
} from './url.ts';

const row = (key: string, value: string, more: Partial<Row> = {}): Row => ({
  ...newRow(key, value),
  ...more,
});
const short = (rows: readonly Row[]) =>
  rows.map((r) => `${r.enabled ? '' : '!'}${r.key}=${r.value}`);

describe('params to URL', () => {
  it('writes enabled rows and keeps the rest of the URL', () => {
    const rows = [row('a', '1'), row('b', '2', { enabled: false }), row('c', '')];
    expect(urlWithParams('{{base}}/x?old=1#top', rows)).toBe('{{base}}/x?a=1&c=#top');
    expect(urlWithParams('http://h/x?old=1', [])).toBe('http://h/x');
    expect(urlWithParams('http://h', [row('', '')])).toBe('http://h');
  });

  it('encodes only what would split the query', () => {
    expect(urlWithParams('h', [row('a=b&c', '1&2#3=4')])).toBe('h?a%3Db%26c=1%262%233=4');
    expect(urlWithParams('h', [row('q', '{{name}} é +')])).toBe('h?q={{name}} é +');
  });

  it('keeps the difference between "?flag" and "?flag="', () => {
    expect(urlWithParams('h?flag&b=1', [row('flag', ''), row('b', '2')])).toBe('h?flag&b=2');
    expect(urlWithParams('h?flag=&b=1', [row('flag', ''), row('b', '2')])).toBe('h?flag=&b=2');
  });
});

describe('URL to params', () => {
  it('keeps IDs, descriptions and disabled rows', () => {
    const rows = [
      row('a', '1', { description: 'first' }),
      row('off', 'x', { enabled: false }),
      row('b', '2', { description: 'second' }),
    ];
    const updated = paramsFromUrl('h?a=10&b=2&c=3', rows);
    expect(short(updated)).toEqual(['a=10', '!off=x', 'b=2', 'c=3']);
    expect(updated.slice(0, 3).map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(updated[0]?.description).toBe('first');
  });

  it('knows which row moved when one is added or removed in the middle', () => {
    const rows = [row('a', '1'), row('b', '2'), row('c', '3', { description: 'last' })];
    expect(paramsFromUrl('h?a=1&c=3', rows).map((r) => r.id)).toEqual([rows[0]?.id, rows[2]?.id]);
    const added = paramsFromUrl('h?new=0&a=1&b=2&c=3', rows);
    expect(short(added)).toEqual(['new=0', 'a=1', 'b=2', 'c=3']);
    expect(added[3]?.description).toBe('last');
    expect(short(paramsFromUrl('h', rows))).toEqual([]);
  });

  it('shows what was typed, and keeps a value that had to be encoded', () => {
    expect(short(paramsFromUrl('h?a=b=c&d&=e&x=%20', []))).toEqual(['a=b=c', 'd=', '=e', 'x=%20']);
    const rows = [row('a', '1&2')];
    expect(paramsFromUrl(urlWithParams('h', rows), rows)).toEqual(rows);
  });

  it('settles: applying both directions again changes nothing', () => {
    for (const url of ['h?a=1&&b', 'h?x=1&x=2#f?no=1', 'h?a=%26&b=c=d', '{{u}}/p?{{k}}={{v}}']) {
      const rows = paramsFromUrl(url, []);
      const once = urlWithParams(url, rows);
      expect(paramsFromUrl(once, rows)).toEqual(rows);
      expect(urlWithParams(once, rows)).toBe(once);
    }
  });
});

describe('path variables', () => {
  it('are found in the path only', () => {
    expect(pathVariableNames('http://h:8080/users/:id/posts/:post_id?at=/:no#/:no')).toEqual([
      'id',
      'post_id',
    ]);
    expect(pathVariableNames('localhost:3000/:a/:a')).toEqual(['a']);
    expect(pathVariableNames('{{base}}/:a')).toEqual(['a']);
    expect(pathVariableNames('http://:host')).toEqual([]);
  });

  it('keep their value while the name is being typed', () => {
    const current = [{ key: 'i', value: '7', description: 'd' }];
    expect(pathVariablesFromUrl('h/:id', current)).toEqual([
      { key: 'id', value: '7', description: 'd' },
    ]);
    expect(pathVariablesFromUrl('h/:x/:i', current).map((v) => v.value)).toEqual(['', '7']);
  });
});

describe('resolveUrl', () => {
  const resolve = (url: string, value = 'v') =>
    resolveUrl(url, [{ key: 'id', value, description: '' }]).href;

  it('adds http:// and fills in path variables', () => {
    expect(resolve('localhost:3000/a')).toBe('http://localhost:3000/a');
    expect(resolve(' https://h/:id/x?y=:id', 'a/b?c')).toBe('https://h/a%2Fb%3Fc/x?y=:id');
    expect(resolve('[::1]:80/a')).toBe('http://[::1]/a');
  });

  it('explains what is wrong', () => {
    expect(() => resolve('  ')).toThrow(/Enter a URL/);
    expect(() => resolve('h/:id', '')).toThrow(/“id”/);
    expect(() => resolve('file:///etc/passwd')).toThrow(/file:\/\//);
    expect(() => resolve('http://h:99999')).toThrow(/not valid/);
  });
});
