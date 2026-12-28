import type { MockedObject } from 'vitest';
import { ConnectionTypeResolver } from './connection-type-resolver';
import { of } from 'rxjs';
import { S3LocalConnectionService } from '../connectors/s3/extension/s3-local-connection.service';
import { ConnectionTypeEnum } from './dto/S3Connection';
import { spyObj } from '../../../../testing/spy-obj';
import { THIS_PC_ID } from '../connectors/disk/disk-ids';

describe('ConnectionTypeResolver', () => {
    let local: MockedObject<S3LocalConnectionService>;
    let resolver: ConnectionTypeResolver;

    beforeEach(() => {
        local = spyObj<S3LocalConnectionService>('S3LocalConnectionService', ['holdsConnection']);
        resolver = new ConnectionTypeResolver(local);
    });

    function typeOf(id: string): string {
        let type: string;
        resolver.typeOf(id).subscribe(t => type = t);
        return type;
    }

    it('answers local for an id this device holds a record for', () => {
        local.holdsConnection.mockReturnValue(of(true));

        expect(typeOf('dev-1')).toBe(ConnectionTypeEnum.local);
    });

    // Asked connector-blind. An S3-shaped read answers "not here" for a record that is on
    // the device but has no keys, which sent its delete to the backend and left the row.
    it('answers cloud only for an id it holds no record for', () => {
        local.holdsConnection.mockReturnValue(of(false));

        expect(typeOf('acct-1')).toBe(ConnectionTypeEnum.cloud);
        expect(local.holdsConnection).toHaveBeenCalledWith('acct-1');
    });

    it('answers local for This PC, which no record names', () => {
        expect(typeOf(THIS_PC_ID)).toBe(ConnectionTypeEnum.local);
        expect(local.holdsConnection).not.toHaveBeenCalled();
    });
});
