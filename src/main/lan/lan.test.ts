import { describe, expect, it } from 'vitest';
import { deviceNameSchema, parseAddress } from '../../shared/lan.ts';
import { decodeInvite, encodeInvite, newToken } from './inviteCode.ts';

describe('invite codes', () => {
  const content = {
    addresses: ['192.168.0.15', '10.0.0.2'],
    port: 47_321,
    fingerprint: 'ab'.repeat(32),
    token: newToken(),
  };

  it('hold everything needed, and survive line breaks', () => {
    const code = encodeInvite(content);
    expect(decodeInvite(` ${code.slice(0, 30)}\n${code.slice(30)} `)).toEqual(content);
  });

  it('explain what is wrong with a bad copy', () => {
    const code = encodeInvite(content);
    expect(() => decodeInvite(code.slice(0, -2))).toThrow('incomplete');
    expect(() => decodeInvite(code.replace(/.$/, (c) => (c === 'A' ? 'Q' : 'A')))).toThrow(
      'incomplete',
    );
    expect(() => decodeInvite('hello')).toThrow('not an invite code');
  });
});

it.each([
  ['192.168.0.5', '192.168.0.5:47321'],
  [' 192.168.0.5:5000 ', '192.168.0.5:5000'],
  ['ann.local', 'ann.local:47321'],
  ['[fe80::1]:80', '[fe80::1]:80'],
  ['http://x', undefined],
  ['a:99999', undefined],
  ['a/b', undefined],
  ['', undefined],
])('reads the address %s', (text, expected) => {
  expect(parseAddress(text)).toBe(expected);
});

it('refuses names that could look like another one', () => {
  expect(deviceNameSchema.safeParse('Zoë 👩‍💻').success).toBe(true);
  expect(deviceNameSchema.safeParse('Ann\u202egnp').success).toBe(false);
  expect(deviceNameSchema.safeParse('  ').success).toBe(false);
});
