import { HttpErrorResponse } from '@angular/common/http';

/**
 * A part PUT succeeded but its ETag response header was unreadable — the bucket's CORS rule does
 * not list ETag in ExposeHeaders. Distinct from a transfer failure: every byte arrived.
 */
export class EtagUnreadableError extends Error {
    constructor() {
        super('Part uploaded but its ETag response header was not readable');
        this.name = 'EtagUnreadableError';
    }
}

/**
 * The presign response did not cover exactly the part numbers that were asked for. Uploading it
 * anyway would complete a manifest missing those parts, which S3 accepts — leaving a truncated
 * object reported as a success.
 */
export class PresignMismatchError extends Error {
    constructor() {
        super('Upload parts could not be prepared');
        this.name = 'PresignMismatchError';
    }
}

/**
 * The source object changed under a multi-part read: its ETag no longer matches. Retrying the
 * part cannot help — the retry re-presigns the DESTINATION.
 */
export class SourceChangedError extends Error {
    constructor() {
        super('The source object changed while it was being copied. Try the copy again.');
        this.name = 'SourceChangedError';
    }
}

/**
 * Which evidence produced the verdict. 'opted-out' and 'hopeless' are proof about the bucket;
 * 'inferred' rests on a status 0, which plain network loss produces too.
 */
type CorsBlockedReason = 'opted-out' | 'hopeless' | 'inferred';

/** The CORS rule was applied and the ETag is still unreadable, so it never will be. */
export class CorsBlockedError extends Error {
    constructor(readonly reason: CorsBlockedReason) {
        super('Bucket CORS does not expose ETag');
        this.name = 'CorsBlockedError';
    }
}

/** XHR reports a blocked preflight as status 0, not as the `TypeError` `isConnectivityError` looks
 *  for. Ambiguous: plain network loss is identical, so never conclude "CORS" from this alone. */
export function isPreflightShaped(error: unknown): boolean {
    return error instanceof HttpErrorResponse && error.status === 0;
}

export function isCorsShaped(error: unknown): boolean {
    return error instanceof EtagUnreadableError || isPreflightShaped(error);
}

/** Multipart cannot proceed without a readable part ETag. A single PUT does not need one. */
export function blockedOnEtag(error: unknown): boolean {
    return error instanceof CorsBlockedError || error instanceof EtagUnreadableError;
}

/** 'inferred' rests on a status 0, which plain network loss produces too. */
export function provesBucketBlocked(error: unknown): boolean {
    return error instanceof CorsBlockedError && error.reason !== 'inferred';
}
