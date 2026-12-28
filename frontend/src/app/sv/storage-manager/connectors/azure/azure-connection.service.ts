import { Injectable } from '@angular/core';
import { defer, from, map, Observable } from 'rxjs';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { AzureBlobAuth, AzureBlobConnection } from '../../service/dto/connection';
import { saveEditedConnection, saveNewConnection } from '../device-secret.store';
import { AzureSecretStore } from './azure-secret.store';
import { normaliseEndpoint } from './azure-endpoint';

/** What the dialog saves. An absent `secret` on an edit keeps the stored one. */
export interface AzureBlobFields {
    connectionName: string;
    accountName: string;
    endpoint: string;
    container?: string;
    auth: AzureBlobAuth;
    secret?: string;
}

/** Writes Azure records itself, because S3LocalConnectionService drops `connector`. */
@Injectable({ providedIn: 'root' })
export class AzureBlobConnectionService {

    constructor(private credentials: CredentialsStorageService,
                private secrets: AzureSecretStore) {
    }

    create(fields: AzureBlobFields): Observable<string> {
        return defer(() => {
            const connection: AzureBlobConnection = {
                connectionId: crypto.randomUUID(),
                type: ConnectionTypeEnum.local,
                ...recordFields(fields),
            };
            return from(saveNewConnection(this.credentials, this.secrets, connection,
                { kind: fields.auth, value: fields.secret ?? '' })).pipe(map(() => connection.connectionId));
        });
    }

    update(existing: AzureBlobConnection, fields: AzureBlobFields): Observable<string> {
        return defer(() => {
            const connection: AzureBlobConnection = { ...existing, ...recordFields(fields) };
            if (!fields.container) {
                delete connection.container;
            }
            return from(saveEditedConnection(this.credentials, this.secrets, connection,
                fields.secret ? { kind: fields.auth, value: fields.secret } : undefined)).pipe(map(() => connection.connectionId));
        });
    }
}

function recordFields(fields: AzureBlobFields): Omit<AzureBlobConnection, 'connectionId' | 'type'> {
    const container = (fields.container ?? '').trim();
    return {
        connectionName: fields.connectionName.trim(),
        connector: 'azure',
        accountName: fields.accountName.trim(),
        endpoint: normaliseEndpoint(fields.endpoint),
        auth: fields.auth,
        ...(container ? { container } : {}),
    };
}
