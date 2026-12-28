import { CorsOutcome } from './CorsOutcome';

export interface CreateBucketRequest {
    name: string;
    /** AWS only: where the bucket lives. Other providers place a bucket by their endpoint. */
    region?: string;
}

/**
 * What a create answers. `cors` is the backend's per-bucket outcome when the connection applies
 * CORS automatically, and null when it does not or the bucket was created from a device, which
 * needs no CORS to reach it.
 */
export interface CreatedBucket {
    name: string;
    region?: string;
    cors?: CorsOutcome | null;
}

/** A connection limited to one bucket cannot reach a bucket it creates, so it may not create one. */
export class ScopedConnectionCreateError extends Error {
    readonly code = 'ScopedConnection';

    constructor() {
        super('This connection is limited to one bucket.');
        this.name = 'ScopedConnectionCreateError';
    }
}
