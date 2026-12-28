import { S3Connection } from './S3Connection';
import { unsupportedForAccount } from './account-capacity';

describe('unsupportedForAccount', () => {
    const connection = (over: Partial<S3Connection>) => ({ connectionName: 'c', ...over }) as S3Connection;

    it('passes a connection the account can hold', () => {
        expect(unsupportedForAccount(connection({ serviceEndpoint: 'https://s3.wasabisys.com' }))).toEqual([]);
    });

    // The server gives a custom endpoint path-style addressing on its own, and resolves a real
    // AWS bucket's region per request, so neither has to travel with the connection.
    it('lets a connection through on the two settings the server works out for itself', () => {
        expect(unsupportedForAccount(connection({ pathStyle: true, region: 'eu-west-1' }))).toEqual([]);
    });

    it('lets a connection with assume role through', () => {
        expect(unsupportedForAccount(connection({
            assumeRole: true, roleArn: 'arn:aws:iam::1:role/r', externalId: 'xx',
            stsEndpoint: 'https://sts.example',
        }))).toEqual([]);
    });

    // Silently dropped by the server exactly like the rest, and easy to forget.
    it('names a saved bucket list', () => {
        expect(unsupportedForAccount(connection({ bucketList: 'one,two' }))).toEqual(['a saved bucket list']);
    });

    it('does not count a field that is present but unset', () => {
        expect(unsupportedForAccount(connection({ bucketList: '' }))).toEqual([]);
    });
});
