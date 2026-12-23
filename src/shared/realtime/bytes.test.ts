import { describe, expect, it } from 'vitest';
import { hexDump, toBase64 } from './bytes.ts';

describe('binary data', () => {
  it('is written as lines of hex', () => {
    const bytes = new TextEncoder().encode('Hello, world!\n1234');
    expect(hexDump(bytes)).toBe(
      [
        '00000000  48 65 6c 6c 6f 2c 20 77 6f 72 6c 64 21 0a 31 32  Hello, world!.12',
        `00000010  33 34${' '.repeat(42)}  34`,
      ].join('\n'),
    );
    expect(hexDump(new Uint8Array())).toBe('');
  });

  it('is written as Base64, also when it is long', () => {
    const bytes = Uint8Array.from({ length: 20_000 }, (_, i) => i % 256);
    const back = Uint8Array.from(atob(toBase64(bytes)), (letter) => letter.charCodeAt(0));
    expect(back).toEqual(bytes);
  });
});
