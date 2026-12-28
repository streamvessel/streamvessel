export interface Encryptor {
    encrypt(plain: string): string;
    decrypt(cipher: string): string;
    isAvailable(): boolean;
}

export const plaintextEncryptor: Encryptor = {
    encrypt: (plain) => plain,
    decrypt: (cipher) => cipher,
    isAvailable: () => false,
};
