import { HttpErrorResponse } from '@angular/common/http';
import { isConnectivityError } from './connectivity-error';
import { answered, errorFacts, providerSaid } from './storage-error-facts';

const MESSAGES: Record<string, string> = {
    BucketAlreadyExists: 'That name is taken by another account.',
    BucketAlreadyOwnedByYou: 'You already have a bucket with this name.',
    InvalidBucketName: 'The provider refused this name.',
    AccessDenied: 'These credentials are not allowed to create buckets.',
    TooManyBuckets: 'This account has reached its bucket limit.',
    InvalidLocationConstraint: 'The provider refused this region.',
    IllegalLocationConstraintException: 'The provider refused this region.',
    ScopedConnection: 'This connection is limited to one bucket.',
};

/** The provider's error code, from an SDK error on a device or the backend's answer on web. */
export function codeOf(err: any): string | undefined {
    if (err instanceof HttpErrorResponse) {
        return err.error?.s3ErrorCode || undefined;
    }
    return err?.code || err?.Code || err?.name;
}

/** Refusals that are about the name, which the dialog shows under the name field. */
const NAME_CODES = new Set(['BucketAlreadyExists', 'BucketAlreadyOwnedByYou', 'InvalidBucketName']);

/** True when the provider refused the name itself, rather than the request. */
export function isNameRefusal(err: unknown): boolean {
    const code = codeOf(err);
    return !!code && NAME_CODES.has(code);
}

/** A sentence for the create dialog. Never throws, whatever it is handed. */
export function bucketCreationMessage(err: unknown): string {
    const code = codeOf(err);
    if (code && MESSAGES[code]) {
        return MESSAGES[code];
    }
    if (err instanceof HttpErrorResponse) {
        // A server from before the endpoint maps only GET on the path.
        if (err.status === 405) {
            return 'This server cannot create buckets yet.';
        }
        const facts = errorFacts(err);
        if (err.status === 404 && !answered(facts)) {
            return 'This connection could not be found. It may have been removed.';
        }
        if (err.status === 403) {
            return MESSAGES['AccessDenied'];
        }
        if (err.status === 0) {
            return 'Could not reach the server. Check your connection and try again.';
        }
        return answered(facts) ? `Could not create the bucket. ${providerSaid(facts, 'It')}.` : 'Could not create the bucket.';
    }
    // A device reaches the provider itself: a fetch that never answered names no code.
    if (isConnectivityError(err)) {
        return 'Could not reach the storage provider. Check your connection and try again.';
    }
    const detail = (err as any)?.message;
    return detail ? `Could not create the bucket: ${detail}` : 'Could not create the bucket.';
}
