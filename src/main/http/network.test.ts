import { describe, expect, it } from 'vitest';
import { isBypassed, matchesHost, parseSystemProxy } from './network.ts';

describe('host matching', () => {
  it.each([
    ['https://api.example.com', '*.example.com', true],
    ['https://example.com', '*.example.com', false],
    ['https://example.com', 'EXAMPLE.com', true],
    ['https://example.com:8443', 'example.com:8443', true],
    ['https://example.com', 'example.com:8443', false],
    ['https://example.com', 'example.com:443', true],
    ['http://[::1]:3000', '::1', true],
    ['https://notexample.com', '*.example.com', false],
  ])('%s against %s is %s', (url, pattern, expected) => {
    expect(matchesHost(new URL(url), pattern)).toBe(expected);
  });

  it('reads the bypass list', () => {
    const url = new URL('http://a.internal');
    expect(isBypassed(url, 'localhost, .internal')).toBe(true);
    expect(isBypassed(url, '*')).toBe(true);
    expect(isBypassed(url, '')).toBe(false);
  });
});

describe('the system proxy', () => {
  it('uses the first entry', () => {
    expect(parseSystemProxy('DIRECT')).toBeUndefined();
    expect(parseSystemProxy('PROXY p.test:3128; DIRECT')).toMatchObject({
      host: 'p.test',
      port: 3128,
    });
    expect(() => parseSystemProxy('SOCKS5 p.test:1080')).toThrow(/not supported/);
  });
});
