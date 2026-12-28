import { S3Connection } from './S3Connection';

// The server ignores JSON it does not know, so a connection carrying one of these is created
// in the account without it and then does not work. Path-style addressing and the region are
// deliberately absent: the server applies the first to any custom endpoint and resolves the
// second per bucket, so losing them costs nothing.
const DROPPED_BY_ACCOUNT: { key: keyof S3Connection; label: string }[] = [
    { key: 'bucketList', label: 'a saved bucket list' },
];

/** The labels of the settings this connection would lose in the account. */
export function unsupportedForAccount(connection: S3Connection): string[] {
    return DROPPED_BY_ACCOUNT.filter(field => !!connection[field.key]).map(field => field.label);
}
