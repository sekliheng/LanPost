import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration, formatJson, formatXml } from './format.ts';
import { responseCookies, rowsToText, textToRows } from './headers.ts';
import { newRow } from './requests.ts';

describe('formatJson', () => {
  it('indents without changing any value', () => {
    const text =
      '{"id":12345678901234567890,"a":[1,{"b":"x, {y}: \\"z\\""}],"e":[],"f":{ },"id":1.0}';
    const formatted = formatJson(text);
    expect(formatted).toBe(
      [
        '{',
        '  "id": 12345678901234567890,',
        '  "a": [',
        '    1,',
        '    {',
        '      "b": "x, {y}: \\"z\\""',
        '    }',
        '  ],',
        '  "e": [],',
        '  "f": {},',
        '  "id": 1.0',
        '}',
      ].join('\n'),
    );
    expect(formatJson(formatted)).toBe(formatted);
  });

  it('copes with text that is not JSON', () => {
    expect(formatJson('')).toBe('');
    expect(formatJson('"unfinished')).toBe('"unfinished');
    expect(formatJson(']]}').length).toBeGreaterThan(0);
  });

  it('is fast on large input', () => {
    const text = JSON.stringify(
      Array.from({ length: 60_000 }, (_, i) => ({ id: i, name: 'x'.repeat(50) })),
    );
    const start = performance.now();
    formatJson(text);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe('formatXml', () => {
  it('indents elements but leaves text alone', () => {
    expect(formatXml('<?xml version="1.0"?><a><b x=">">1 <i>2</i></b><c/><d></d></a>')).toBe(
      [
        '<?xml version="1.0"?>',
        '<a>',
        '  <b x=">">1 <i>2</i></b>',
        '  <c/>',
        '  <d></d>',
        '</a>',
      ].join('\n'),
    );
  });
});

describe('sizes and times', () => {
  it('are easy to read', () => {
    expect([0, 999, 1000, 45_600, 5_000_000, 999_999].map(formatBytes)).toEqual([
      '0 B',
      '999 B',
      '1.00 KB',
      '45.6 KB',
      '5.00 MB',
      '1.00 MB',
    ]);
    expect([1.234, 250.4, 1500, 61_000].map(formatDuration)).toEqual([
      '1.2 ms',
      '250 ms',
      '1.50 s',
      '1 min 1 s',
    ]);
  });
});

describe('bulk editing', () => {
  it('goes to text and back without losing descriptions', () => {
    const rows = [
      { ...newRow('Accept', 'a: b'), description: 'why' },
      { ...newRow('X', '1'), enabled: false },
    ];
    expect(rowsToText(rows)).toBe('Accept: a: b\n// X: 1');
    expect(textToRows(rowsToText(rows), rows)).toEqual(rows);
    const edited = textToRows('X: 2\nNew\n\n', rows);
    expect(edited.map((r) => [r.key, r.value, r.enabled])).toEqual([
      ['X', '2', true],
      ['New', '', true],
    ]);
    expect(edited[0]?.id).toBe(rows[1]?.id);
  });
});

describe('responseCookies', () => {
  it('reads attributes in any case', () => {
    const [cookie] = responseCookies([
      ['X', '1'],
      ['set-cookie', 'id=a=b; PATH=/; HttpOnly; secure; SameSite=Lax; Max-Age=60; Expires=never'],
    ]);
    expect(cookie).toMatchObject({
      name: 'id',
      value: 'a=b',
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      expires: 'After 60 seconds',
    });
  });
});
