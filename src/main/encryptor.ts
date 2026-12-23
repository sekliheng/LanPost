import { safeStorage } from 'electron';
import type { Encryptor } from './services/localValues.ts';

/** Uses the macOS keychain or Windows data protection. */
export const systemEncryptor: Encryptor = {
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
};
