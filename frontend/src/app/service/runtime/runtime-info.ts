export abstract class RuntimeInfo {
    abstract getVersion(): string | undefined;
    abstract applyUpdate(): void;
    /** The installed client's own id where the host assigns one (the extension's), else undefined. */
    abstract getClientId(): string | undefined;
    /**
     * True where the host means to encrypt stored credentials and cannot, so they are on disk in
     * the clear: the desktop app without safeStorage. Never true on web or in the extension,
     * which promise no such encryption.
     */
    abstract credentialEncryptionUnavailable(): boolean;
}
