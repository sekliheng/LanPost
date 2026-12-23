import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { colors, type Color } from '../../src/shared/colors.ts';

const css = readFileSync('src/renderer/src/index.css', 'utf8');
const texts: Color[] = [
  ...(['ink', 'muted', 'brand', 'danger', 'success'] as const),
  ...(['warning', 'info', 'patch', 'delete', 'live'] as const),
];
const surfaces: Color[] = ['canvas', 'panel', 'raised', 'float', 'selected'];

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** From 1, the same, to 21, black on white. */
function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

describe.each(['light', 'dark'] as const)('the %s theme', (theme) => {
  const palette = colors[theme];
  const pairs = (front: readonly Color[], back: readonly Color[], least: number) =>
    front.flatMap((f) =>
      back
        .map((b) => ({ pair: `${f} on ${b}`, ratio: contrast(palette[f], palette[b]) }))
        .filter(({ ratio }) => ratio < least),
    );

  it('has the same values in the window', () => {
    const [before = '', after = ''] = css.split('@media (prefers-color-scheme: dark)');
    const block = theme === 'light' ? before : (after.split('@theme')[0] ?? '');
    const found = [...block.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map(([, k, v]) => [k, v]);
    expect(Object.fromEntries(found)).toMatchObject(palette);
  });

  it('has readable text on every surface', () => {
    expect(pairs(texts, surfaces, 4.5)).toEqual([]);
    // What is pressed.
    expect(pairs(['ink', 'muted'], ['line'], 4.5)).toEqual([]);
    expect(pairs(['primary-ink'], ['primary', 'primary-hover', 'primary-pressed'], 4.5)).toEqual(
      [],
    );
    // Initials of people.
    expect(pairs(['canvas'], ['info', 'patch', 'live', 'success', 'warning'], 4.5)).toEqual([]);
  });

  it('has input borders, icons and focus rings that stand out', () => {
    expect(pairs(['field', 'brand'], surfaces, 3)).toEqual([]);
  });
});

it('has no color outside the list', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.(tsx?|css|html)$/.test(file) && !/\.test\.ts$/.test(file))
    .filter((file) => file !== 'shared/colors.ts' && file !== 'renderer/src/index.css');
  expect(files.length).toBeGreaterThan(100);
  const raw =
    /['"`:\s]#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\w(-])|\b(?:rgb|hsl|oklch)a?\(|-(?:red|green|blue|black|white|gray|slate|zinc|neutral|stone|amber|orange|yellow|teal|purple|pink)(?:-\d+)?(?:\/\d+)?["'`\s]/i;
  const found = files.flatMap((file) =>
    readFileSync(`src/${file}`, 'utf8')
      .split('\n')
      .filter((line) => raw.test(line))
      .map((line) => `${file}: ${line.trim()}`),
  );
  expect(found).toEqual([]);
});
