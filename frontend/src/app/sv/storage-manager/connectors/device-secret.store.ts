import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { CredentialsStorageService, TOKEN_PREFIX } from '../service/credentials-storage.service';
import { Connection } from '../service/dto/connection';

/**
 * A connector's secrets on this device, under the TOKEN_PREFIX GitHub's use: CredentialsStorageService.remove()
 * clears that prefix alone, so a secret under another would outlive its connection.
 */
export abstract class DeviceSecretStore<T> {

    /** A storage read per object would slow a folder copy. Dropped on any change the store reports. */
    private readonly read = new Map<string, T | null>();

    protected constructor(private storage: KeyValueStorage, private isSecret: (value: unknown) => value is T) {
        // The record can change in another window too.
        this.storage.onChangedWithPrefix(TOKEN_PREFIX)
            .subscribe(change => this.read.delete(change.key.slice(TOKEN_PREFIX.length)));
    }

    async put(connectionId: string, secret: T): Promise<void> {
        // Before and after: a read during the write would put the old secret back.
        this.read.delete(connectionId);
        await this.storage.set(TOKEN_PREFIX + connectionId, secret);
        this.read.delete(connectionId);
    }

    async get(connectionId: string): Promise<T | null> {
        if (this.read.has(connectionId)) {
            return this.read.get(connectionId)!;
        }
        const stored = await this.storage.get<unknown>(TOKEN_PREFIX + connectionId);
        // GitHub tokens share the prefix.
        const secret = this.isSecret(stored) ? stored : null;
        this.read.set(connectionId, secret);
        return secret;
    }

    async remove(connectionId: string): Promise<void> {
        this.read.delete(connectionId);
        await this.storage.remove(TOKEN_PREFIX + connectionId);
        this.read.delete(connectionId);
    }
}

/**
 * The record first, then the secret: a record with no secret shows as broken and can be deleted, while a secret
 * no record names survives every deletion. If the secret fails, the record goes too.
 */
export async function saveNewConnection<T>(records: CredentialsStorageService, secrets: DeviceSecretStore<T>,
                                           connection: Connection, secret: T): Promise<void> {
    await records.put(connection.connectionId, connection);
    try {
        await secrets.put(connection.connectionId, secret);
    } catch (e) {
        await records.remove(connection.connectionId);
        throw e;
    }
}

/**
 * No `secret` keeps the stored one. The secret first here: the record carries the address, so writing it first
 * and then failing would pair the old secret with a new server. If the record fails, the old secret is put
 * back, or the new one would go to the old server.
 */
export async function saveEditedConnection<T>(records: CredentialsStorageService, secrets: DeviceSecretStore<T>,
                                              connection: Connection, secret?: T): Promise<void> {
    if (!secret) {
        await records.put(connection.connectionId, connection);
        return;
    }
    const previous = await secrets.get(connection.connectionId);
    await secrets.put(connection.connectionId, secret);
    try {
        await records.put(connection.connectionId, connection);
    } catch (e) {
        if (previous) {
            await secrets.put(connection.connectionId, previous);
        } else {
            await secrets.remove(connection.connectionId);
        }
        throw e;
    }
}
