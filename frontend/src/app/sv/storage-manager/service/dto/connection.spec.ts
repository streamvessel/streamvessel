import { Connection, DriveConnection, GitHubConnection, isS3Connection } from './connection';
import { S3Connection } from './S3Connection';

describe('isS3Connection', () => {
    const s3 = { connectionName: 'n', accessKey: 'AK', secretKey: 'SK',
                 serviceEndpoint: 'e' } as S3Connection;

    const drive: DriveConnection = {
        connectionName: 'd', connector: 'drive', account: 'a@b.c', grantedRootIds: [],
    };

    const github: GitHubConnection = {
        connectionName: 'g', connector: 'github', account: 'octocat',
    };

    // The zero-migration guarantee: every connection stored before connectors
    // existed has no `connector` field at all.
    it('treats an absent connector as s3', () => {
        expect(isS3Connection(s3)).toBe(true);
    });

    it('treats an explicit s3 connector as s3', () => {
        expect(isS3Connection({ ...s3, connector: 's3' })).toBe(true);
    });

    it('rejects another connector', () => {
        expect(isS3Connection(drive)).toBe(false);
    });

    // Not redundant with the drive case above: this is the one that fails if the check
    // ever becomes "not drive" instead of "is s3".
    it('rejects a github connection', () => {
        expect(isS3Connection(github)).toBe(false);
    });

    // Explicit connector, so this proves narrowing rather than re-proving the default.
    it('narrows to S3Connection so the S3 fields are reachable', () => {
        const c: Connection = { ...s3, connector: 's3' };
        expect(isS3Connection(c) ? c.accessKey : null).toBe('AK');
    });
});
