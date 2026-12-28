import type { S3Connection } from '../../src/app/sv/storage-manager/service/dto/S3Connection';
import {
    MINISTACK_ACCESS_KEY,
    MINISTACK_ENDPOINT,
    MINISTACK_REGION,
    MINISTACK_SECRET_KEY,
} from '../fixtures/ministack';

const SEEDED_CONNECTION_ID = '5eeded00-0000-4000-8000-000000000001';

export type ConnectionSeed = {
    id: string;
    storageKey: string;
    record: S3Connection;
};

export type OpenSeeded = (overrides?: Partial<S3Connection>) => Promise<ConnectionSeed>;

/** Builds the record `S3LocalConnectionService.createConnection` would have written. */
export function makeConnectionSeed(overrides: Partial<S3Connection> = {}): ConnectionSeed {
    const record: S3Connection = {
        connectionId: SEEDED_CONNECTION_ID,
        connectionName: 'e2e seeded',
        // Not ConnectionTypeEnum: importing it pulls a runtime src/ module into the e2e bundle.
        type: 'local' as S3Connection['type'],
        accessKey: MINISTACK_ACCESS_KEY,
        secretKey: MINISTACK_SECRET_KEY,
        serviceEndpoint: MINISTACK_ENDPOINT,
        region: MINISTACK_REGION,
        pathStyle: true,
        bucketList: '',
        bucketPath: '',
        assumeRole: false,
        roleArn: '',
        externalId: '',
        stsEndpoint: '',
        ...overrides,
    };
    return {
        id: record.connectionId!,
        storageKey: `S3C_${record.connectionId}`,
        record,
    };
}
