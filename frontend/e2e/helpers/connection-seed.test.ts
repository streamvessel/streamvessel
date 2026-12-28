import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeConnectionSeed } from './connection-seed';
import { MINISTACK_ACCESS_KEY, MINISTACK_ENDPOINT } from '../fixtures/ministack';

describe('makeConnectionSeed', () => {
    it('keys the record the way CredentialsStorageService does', () => {
        const seed = makeConnectionSeed();
        assert.equal(seed.storageKey, `S3C_${seed.id}`);
        assert.equal(seed.record.connectionId, seed.id);
    });

    it('defaults to a working MiniStack connection', () => {
        const { record } = makeConnectionSeed();
        assert.equal(record.serviceEndpoint, MINISTACK_ENDPOINT);
        assert.equal(record.accessKey, MINISTACK_ACCESS_KEY);
        assert.equal(record.pathStyle, true);
        assert.equal(record.type, 'local');
    });

    it('writes every key the app persists, so an assume-role seed reads like a real record', () => {
        const { record } = makeConnectionSeed();
        assert.deepEqual(Object.keys(record).sort(), [
            'accessKey', 'assumeRole', 'bucketList', 'bucketPath', 'connectionId',
            'connectionName', 'externalId', 'pathStyle', 'region', 'roleArn',
            'secretKey', 'serviceEndpoint', 'stsEndpoint', 'type',
        ]);
    });

    it('applies overrides and keeps the key in sync with an overridden id', () => {
        const seed = makeConnectionSeed({
            connectionId: 'abcdef00-0000-4000-8000-000000000009',
            bucketPath: 'some-bucket/team/',
        });
        assert.equal(seed.record.bucketPath, 'some-bucket/team/');
        assert.equal(seed.id, 'abcdef00-0000-4000-8000-000000000009');
        assert.equal(seed.storageKey, 'S3C_abcdef00-0000-4000-8000-000000000009');
    });

    it('returns a fresh record each call so a mutating caller cannot poison the next test', () => {
        const a = makeConnectionSeed();
        a.record.connectionName = 'mutated';
        assert.notEqual(makeConnectionSeed().record.connectionName, 'mutated');
    });
});
