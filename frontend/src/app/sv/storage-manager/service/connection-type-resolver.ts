import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { of } from 'rxjs';
import { map } from 'rxjs/operators';
import { THIS_PC_ID } from '../connectors/disk/disk-ids';
import { S3LocalConnectionService } from '../connectors/s3/extension/s3-local-connection.service';
import { ConnectionType, ConnectionTypeEnum } from './dto/S3Connection';

@Injectable({ providedIn: 'root' })
export class ConnectionTypeResolver {

    constructor(private localConnections: S3LocalConnectionService) {
    }

    /**
     * Read connector-blind. Asking an S3-shaped read answers "not here" for a record that
     * is on the device but has no keys, which would send its delete to the backend.
     */
    typeOf(connectionId: string): Observable<ConnectionType> {
        // This PC is on the device, though no record of it is stored there.
        if (connectionId === THIS_PC_ID) {
            return of(ConnectionTypeEnum.local);
        }
        return this.localConnections.holdsConnection(connectionId).pipe(
            map(held => held ? ConnectionTypeEnum.local : ConnectionTypeEnum.cloud),
        );
    }
}
