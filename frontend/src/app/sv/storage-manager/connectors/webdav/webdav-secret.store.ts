import { Injectable } from '@angular/core';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { TOKEN_PREFIX } from '../../service/credentials-storage.service';

export interface WebDavSecret {
    password: string;
}

/**
 * Deliberately shares GitHub's TOKEN_PREFIX rather than inventing one:
 * CredentialsStorageService.remove() clears TOKEN_PREFIX + id connector-blind, so a secret
 * under any other prefix would outlive the connection that pointed at it. Connection ids
 * are UUIDs, so the two connectors never collide — but one keyspace does now hold two
 * shapes, hence the check in get().
 */
@Injectable({ providedIn: 'root' })
export class WebDavSecretStore {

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
     * Dropped on our own writes and on any change the store reports, so a password edited
     * in another window is not served stale.
     */
    private readonly read = new Map<string, WebDavSecret | null>();

    constructor(private storage: KeyValueStorage) {
        // Not only our own writes: the record can change in another window, or be cleared
        // when the connection is deleted from one.
        this.storage.onChangedWithPrefix(TOKEN_PREFIX)
            .subscribe(change => this.read.delete(change.key.slice(TOKEN_PREFIX.length)));
    }

    async put(connectionId: string, secret: WebDavSecret): Promise<void> {
        // Both sides of the write, as CredentialsStorageService does: a read in flight
        // during it would otherwise re-fill the entry with what the store still held.
        this.read.delete(connectionId);
        await this.storage.set(TOKEN_PREFIX + connectionId, secret);
        this.read.delete(connectionId);
    }

    async get(connectionId: string): Promise<WebDavSecret | null> {
        if (this.read.has(connectionId)) {
            return this.read.get(connectionId)!;
        }
        const stored = await this.storage.get<unknown>(TOKEN_PREFIX + connectionId);
        // Not a cast: a GitHub token here would build 'alice:undefined' silently.
        const secret = isSecret(stored) ? stored : null;
        this.read.set(connectionId, secret);
        return secret;
    }

    async remove(connectionId: string): Promise<void> {
        this.read.delete(connectionId);
        await this.storage.remove(TOKEN_PREFIX + connectionId);
        this.read.delete(connectionId);
    }
}

function isSecret(value: unknown): value is WebDavSecret {
    return !!value && typeof (value as WebDavSecret).password === 'string';
}
