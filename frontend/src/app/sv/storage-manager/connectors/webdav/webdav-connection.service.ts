import { Injectable } from '@angular/core';
import { defer, from, map, Observable } from 'rxjs';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { WebDavSecretStore } from './webdav-secret.store';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { WebDavConnection } from '../../service/dto/connection';
import { WebDavProviderId } from './webdav-providers';

/** What an edit may change. Everything else about the record is preserved. */
export interface WebDavEdits {
    connectionName: string;
    baseUrl: string;
    username: string;
    provider: WebDavProviderId;
    /** Absent or empty means keep the stored one. */
    password?: string;
}

/**
 * Writing a WebDAV record cannot go through S3LocalConnectionService: its field whitelist
 * drops `connector`, so the record reads back as S3. Same reason GitHubConnectionService
 * exists.
 */
@Injectable({ providedIn: 'root' })
export class WebDavConnectionService {

    constructor(private credentials: CredentialsStorageService,
                private secrets: WebDavSecretStore) {
    }

    create(connectionName: string, baseUrl: string, username: string,
           provider: WebDavProviderId, password: string): Observable<string> {
        return defer(() => {
            const connection: WebDavConnection = {
                connectionId: crypto.randomUUID(),
                connectionName,
                connector: 'webdav',
                baseUrl: normaliseBaseUrl(baseUrl),
                username,
                provider,
                type: ConnectionTypeEnum.local,
            };
            return from(this.write(connection, password)).pipe(map(() => connection.connectionId));
        });
    }

    /**
     * Edit an existing connection in place.
     *
     * Separate from create() rather than a flag on it, because the two differ in what
     * they must do when the secret write fails, and that difference is the whole reason
     * this is not one method: create() removes the half-written record, since a record
     * with no secret is a connection that cannot work. Here the connection already
     * existed and the user was changing something — removing it would turn a failed
     * password change into a lost connection.
     *
     * An absent `password` means UNCHANGED, not empty. The dialog cannot show a stored
     * password back, so an edit that only fixes a typo'd address leaves the box blank.
     */
    update(existing: WebDavConnection, edits: WebDavEdits): Observable<string> {
        return defer(() => {
            const connection: WebDavConnection = {
                ...existing,
                connectionName: edits.connectionName,
                baseUrl: normaliseBaseUrl(edits.baseUrl),
                username: edits.username,
                provider: edits.provider,
            };
            return from(this.rewrite(connection, edits.password))
                .pipe(map(() => connection.connectionId));
        });
    }

    private async rewrite(connection: WebDavConnection, password?: string): Promise<void> {
        // The secret first here, the opposite order from write(). A rejected password
        // write must leave the connection exactly as it was, and the record carries the
        // address the secret is used against — writing the record first would leave the
        // old password paired with a new server.
        if (!password) {
            await this.credentials.put(connection.connectionId, connection);
            return;
        }
        // ...which leaves the mirror-image failure: the secret lands and the record does
        // not, so the NEW server's password sits against the OLD address, and the next
        // browse sends it there. Put the old secret back, so a failed save is a failed
        // save rather than a quietly mismatched pair.
        const previous = await this.secrets.get(connection.connectionId);
        await this.secrets.put(connection.connectionId, { password });
        try {
            await this.credentials.put(connection.connectionId, connection);
        } catch (e) {
            if (previous) {
                await this.secrets.put(connection.connectionId, previous);
            } else {
                await this.secrets.remove(connection.connectionId);
            }
            throw e;
        }
    }

    // The record first, then the secret: a record with no secret reports itself broken and
    // can be deleted from the UI, while a secret under an id no record names is unreachable
    // and survives every deletion. If the secret fails, the record goes too.
    private async write(connection: WebDavConnection, password: string): Promise<void> {
        await this.credentials.put(connection.connectionId, connection);
        try {
            await this.secrets.put(connection.connectionId, { password });
        } catch (e) {
            await this.credentials.remove(connection.connectionId);
            throw e;
        }
    }
}

/** Trailing slash removed: paths are joined onto this and would double the slash. */
export function normaliseBaseUrl(url: string): string {
    return (url ?? '').trim().replace(/\/+$/, '');
}
