import { safeStorage } from 'electron';
import type { Encryptor } from './services/localValues.ts';

/**
 * Without a keyring, Chromium on Linux encrypts with a key that is the same everywhere, which
 * protects nothing. That counts as no encryption here.
 */
const hasRealKey = () =>
  process.platform !== 'linux' ||
  !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());

/** Uses the macOS keychain, Windows data protection, or the keyring on Linux. */
export const systemEncryptor: Encryptor = {
  isAvailable: async () => hasRealKey() && (await safeStorage.isAsyncEncryptionAvailable()),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
};
