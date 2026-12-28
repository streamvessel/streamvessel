import { connectionKindChip, connectionTypeChip, marksConnectionKinds, marksConnectionTypes } from './connection-kind';
import { Connection, ConnectionTypeEnum } from '../service/dto/connection';
import { thisPcConnection } from '../connectors/disk/disk-enabled';

const connection = (over: Partial<Connection>): Connection => ({ connectionName: 'c', ...over }) as Connection;

describe('connectionKindChip', () => {
    it('marks a connection in the account', () => {
        expect(connectionKindChip(connection({ type: ConnectionTypeEnum.cloud, owned: true }))).toBe('Cloud');
    });

    it('marks a connection someone else shared, even though it is in the account too', () => {
        expect(connectionKindChip(connection({ type: ConnectionTypeEnum.cloud, owned: false }))).toBe('Shared');
    });

    it('says nothing about a connection on this device', () => {
        expect(connectionKindChip(connection({ type: ConnectionTypeEnum.local }))).toBe('');
        // Every connection stored before the field existed.
        expect(connectionKindChip(connection({}))).toBe('');
    });
});

describe('marksConnectionKinds', () => {
    const device = connection({ type: ConnectionTypeEnum.local });
    const cloud = connection({ type: ConnectionTypeEnum.cloud, owned: true });
    const shared = connection({ type: ConnectionTypeEnum.cloud, owned: false });

    it('leaves This PC out: it names itself, so a list of one kind besides it needs no chips', () => {
        expect(marksConnectionKinds([thisPcConnection(), cloud])).toBe(false);
        expect(marksConnectionTypes([thisPcConnection(), cloud])).toBe(false);
        expect(marksConnectionKinds([thisPcConnection(), device, cloud])).toBe(true);
    });

    it('marks a list that holds more than one kind', () => {
        expect(marksConnectionKinds([device, cloud])).toBe(true);
        expect(marksConnectionKinds([cloud, shared])).toBe(true);
    });

    it('leaves a list of one kind alone', () => {
        expect(marksConnectionKinds([cloud, cloud])).toBe(false);
        expect(marksConnectionKinds([device, device])).toBe(false);
        expect(marksConnectionKinds([])).toBe(false);
        expect(marksConnectionKinds(null)).toBe(false);
    });
});

describe('marksConnectionTypes', () => {
    const s3 = connection({});
    const webdav = connection({ connector: 'webdav' });

    it('names the type of a connection', () => {
        expect([s3, webdav].map(connectionTypeChip)).toEqual(['S3', 'WebDAV']);
    });

    it('marks a list that holds more than one type, and only that', () => {
        expect(marksConnectionTypes([s3, webdav])).toBe(true);
        expect(marksConnectionTypes([s3, s3])).toBe(false);
        expect(marksConnectionTypes(undefined)).toBe(false);
    });
});
