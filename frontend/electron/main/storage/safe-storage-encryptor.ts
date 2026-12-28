import { safeStorage } from 'electron';
import { Encryptor } from './encryptor';

export const safeStorageEncryptor: Encryptor = {
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64')),
    isAvailable: () => safeStorage.isEncryptionAvailable(),
};
