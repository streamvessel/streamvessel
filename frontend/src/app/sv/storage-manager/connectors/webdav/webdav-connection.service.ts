import { Injectable } from '@angular/core';
import { defer, from, map, Observable } from 'rxjs';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { saveEditedConnection, saveNewConnection } from '../device-secret.store';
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
            return from(saveNewConnection(this.credentials, this.secrets, connection, { password })).pipe(map(() => connection.connectionId));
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
            return from(saveEditedConnection(this.credentials, this.secrets, connection,
                edits.password ? { password: edits.password } : undefined))
                .pipe(map(() => connection.connectionId));
        });
    }
}

/** Trailing slash removed: paths are joined onto this and would double the slash. */
export function normaliseBaseUrl(url: string): string {
    return (url ?? '').trim().replace(/\/+$/, '');
}
