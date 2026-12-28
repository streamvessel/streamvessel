import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { CorsOutcome } from '../../service/dto/CorsOutcome';
import { AzureBlobConnection } from '../../service/dto/connection';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { TestConnectionResult } from '../../service/dto/TestConnectionResult';
import { CreateConnectionResult } from '../../service/s3-connection.service';
import { S3BackendConnectionService } from '../s3/backend/s3-backend-connection.service';
import { AzureBlobFields } from './azure-connection.service';

export interface AzureAccountFields extends AzureBlobFields {
    /** Let the backend add the app's CORS rule to the storage account. */
    corsAllowed: boolean;
}

/** Azure connections on the user's account, through the backend routes the S3 ones use. */
@Injectable({ providedIn: 'root' })
export class AzureAccountConnectionService {

    constructor(private backend: S3BackendConnectionService) {
    }

    /** `existing`: the connection being edited, whose stored secret is used where `fields` has none. */
    test(fields: AzureAccountFields, existing?: AzureBlobConnection | null): Observable<TestConnectionResult> {
        return this.backend.testConnection(toRow(fields, existing), !!fields.secret);
    }

    create(fields: AzureAccountFields): Observable<CreateConnectionResult> {
        return this.backend.createConnection(toRow(fields));
    }

    update(existing: AzureBlobConnection, fields: AzureAccountFields): Observable<CorsOutcome[]> {
        return this.backend.updateConnection(toRow(fields, existing));
    }
}

/** The backend's S3-shaped body; see `withAzureFields` for the way back. */
function toRow(fields: AzureAccountFields, existing?: AzureBlobConnection | null): S3Connection {
    const container = (fields.container ?? '').trim();
    const row = {
        ...(existing ? { connectionId: existing.connectionId } : {}),
        type: ConnectionTypeEnum.cloud,
        connector: 'azure',
        connectionName: fields.connectionName.trim(),
        accessKey: fields.accountName.trim(),
        ...(fields.secret ? { secretKey: fields.secret } : {}),
        newSecretKey: !!fields.secret,
        serviceEndpoint: fields.endpoint,
        // Sent empty too: left out, an update would keep the old container. A folder under the same
        // container, which the dialog does not show, is kept, or the edit would widen the connection.
        bucketPath: container && container === existing?.container
            ? (existing as { bucketPath?: string }).bucketPath ?? container : container,
        corsAllowed: fields.corsAllowed,
    };
    return row as unknown as S3Connection;
}
