import { of } from 'rxjs';
import { ConnectionService } from './connection.service';
import { Connection, DriveConnection } from './dto/connection';
import { S3ConnectionService } from './s3-connection.service';

describe('ConnectionService contract', () => {
    // Compile-time only: a DriveConnection must satisfy the shared contract with no
    // narrowing. If ConnectionService ever hard-types to S3Connection, this file stops
    // compiling and the whole suite goes red. A runtime assertion here would test a
    // hand-written fake and prove nothing — no implementation returns a non-S3 record.
    it('accepts a DriveConnection through the shared contract', () => {
        const drive: DriveConnection = {
            connectionName: 'd', connector: 'drive', account: 'a@b.c', grantedRootIds: [],
        };
        const svc: ConnectionService = {
            getConnections: () => of<Connection[]>([drive]),
            getConnection: () => of<Connection>(drive),
            deleteConnection: (id: string) => of(id),
        };
        expect(svc).toBeTruthy();
    });

    // The other direction, and it needs a home in a .ts: the extends sits in a .d.ts,
    // where skipLibCheck suppresses "incorrectly extends". Without this nothing checks
    // that S3ConnectionService still satisfies the contract it claims to extend.
    it('lets an S3ConnectionService stand in for the shared contract', () => {
        const widened: ConnectionService = {} as S3ConnectionService;
        expect(widened).toBeTruthy();
    });
});
