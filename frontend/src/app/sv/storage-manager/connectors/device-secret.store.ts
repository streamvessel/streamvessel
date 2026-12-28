import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { CredentialsStorageService, TOKEN_PREFIX } from '../service/credentials-storage.service';
import { Connection } from '../service/dto/connection';

/**
 * A connector's secrets on this device.
 *
 * Deliberately shares GitHub's TOKEN_PREFIX rather than inventing one:
 * CredentialsStorageService.remove() clears TOKEN_PREFIX + id connector-blind, so a secret
 * under any other prefix would outlive the connection that pointed at it. Connection ids
 * are UUIDs, so the connectors never collide, but one keyspace does hold several shapes,
 * hence the check in get().
 */
export abstract class DeviceSecretStore<T> {

    /**
     * What has been read, so a run of operations does not re-read it per object.
     *
     * The client is rebuilt per operation on purpose — the stored secret can change and
     * the host grant can be revoked from Chrome's extensions page — and that costs a
     * storage round trip each time. A folder copy of 300 objects asked for the same
     * record 300 times, each one a trip through the extension's storage and, before the
     * zone boundary, a change detection pass with it. CredentialsStorageService already
     * carries the same cache for the same reason.
     *
     * Dropped on our own writes and on any change the store reports, so a secret edited
     * in another window is not served stale.
     */
    private readonly read = new Map<string, T | null>();

    protected constructor(private storage: KeyValueStorage, private isSecret: (value: unknown) => value is T) {
        // Not only our own writes: the record can change in another window, or be cleared
        // when the connection is deleted from one.
        this.storage.onChangedWithPrefix(TOKEN_PREFIX)
            .subscribe(change => this.read.delete(change.key.slice(TOKEN_PREFIX.length)));
    }

    async put(connectionId: string, secret: T): Promise<void> {
        // Both sides of the write, as CredentialsStorageService does: a read in flight
        // during it would otherwise re-fill the entry with what the store still held.
        this.read.delete(connectionId);
        await this.storage.set(TOKEN_PREFIX + connectionId, secret);
        this.read.delete(connectionId);
    }

    async get(connectionId: string): Promise<T | null> {
        if (this.read.has(connectionId)) {
            return this.read.get(connectionId)!;
        }
        const stored = await this.storage.get<unknown>(TOKEN_PREFIX + connectionId);
        // Not a cast: a GitHub token here would build 'alice:undefined' silently.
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
 * Saves a new connection. The record first, then the secret: a record with no secret reports
 * itself broken and can be deleted from the UI, while a secret under an id no record names is
 * unreachable and survives every deletion. If the secret fails, the record goes too.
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
 * Saves an edit; no `secret` keeps the stored one. The secret first here, the opposite order from
 * `saveNewConnection`: the record carries the address the secret is used against, so writing it
 * first and then failing would leave the old secret paired with a new server. If the record fails
 * instead, the old secret is put back, or the next request would send the new one to the old server.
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
