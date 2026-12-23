import { afterEach, expect, it, vi } from 'vitest';
import { systemEncryptor } from './encryptor.ts';

const backend = vi.hoisted(() => ({ name: 'basic_text' }));
vi.mock('electron', () => ({
  safeStorage: {
    getSelectedStorageBackend: () => backend.name,
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
  },
}));
const { platform } = process;
const pretend = (value: string) => Object.defineProperty(process, 'platform', { value });
afterEach(() => pretend(platform));

it.each([
  ['linux', 'basic_text', false],
  ['linux', 'unknown', false],
  ['linux', 'gnome_libsecret', true],
  ['linux', 'kwallet6', true],
  ['darwin', 'basic_text', true],
])('on %s with %s, secrets can be saved: %s', async (system, name, expected) => {
  pretend(system);
  backend.name = name;
  expect(await systemEncryptor.isAvailable()).toBe(expected);
});
