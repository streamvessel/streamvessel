import { SharedScope } from './connection-share';
import type { ConnectionBase } from './connection';

// The enum lives in connection.ts because ConnectionBase needs the ConnectionType it
// backs. Both edges here are type-only except this re-export, which is a value — that
// asymmetry is what keeps the cycle harmless.
export { ConnectionTypeEnum } from './connection';
export type { ConnectionType } from './connection';

/**
 * Where an S3 account connection's keys come from. `federated`: it stores none; the
 * backend trades short-lived keys for the user at the storage provider, and only the provider
 * changes it. Read through `isFederated` (`common/federated-connection.ts`). Kept here, free of
 * imports, because the e2e suite compiles this file on its own.
 */
export type CredentialMode = 'stored-key' | 'federated';

export interface S3Connection extends ConnectionBase {
    connector?: 's3';
    accessKey: string;
    secretKey: string;
    serviceEndpoint: string;
    bucketList?: string;
    bucketPath?: string;
    pathStyle?: boolean;
    region?: string;
    assumeRole?: boolean;
    roleArn?: string;
    externalId?: string;
    stsEndpoint?: string;
    /** "Automatically apply CORS rules to the connection's buckets." Already on the wire. */
    corsAllowed?: boolean;
    /** The scopes granted, for display. Never the basis of an access decision.
     *  Response-only, from GET /api/s3/connections. */
    scopes?: SharedScope[];
    /** Read-only, from the backend. `federated`: the storage provider manages it, and it
     *  cannot be edited, tested, deleted or have CORS applied here (`isFederated`). Absent from an
     *  older backend and on a device record, which both mean `stored-key`. */
    credentialMode?: CredentialMode;
}
