import { catchError, identity, MonoTypeOperatorFunction, throwError } from 'rxjs';
import { S3Object } from './s3-object';

/**
 * A file's bytes exactly as stored, never decoded: the editor chooses the encoding, because
 * every decoder on the way (`responseType: 'text'`, `transformToString`, `Blob.text()`) reads
 * UTF-8 and drops a BOM, and saving what that shows rewrites the file.
 */
export interface StoredFile {
    bytes: Uint8Array;
    /** The revision these bytes are, where the storage names a strong one (`strongEtag`). A save
     *  sends it back as If-Match, so a file changed in between is refused rather than overwritten. */
    etag?: string;
    /** The bytes are text the connector decoded and encoded again as UTF-8, not the file's stored
     *  bytes (GitHub's, whose text path turns an LFS pointer into a note): fine to show and edit,
     *  but no proof of what is stored. A reader that compares bytes reads the download instead. */
    reencoded?: true;
}

/** What a save wrote, with the revision it made where the storage reports one. */
export type WrittenFile = S3Object & { etag?: string };

/** A save sent with If-Match and refused because the file changed since it was read (412). */
export class WriteConflict extends Error {
    constructor() {
        super('The file was changed by someone else since it was opened');
        this.name = 'WriteConflict';
    }
}

/** A save refused for its If-Match: 412, or AWS's 409 for another conditional write under way. */
export function isWriteConflict(error: any): boolean {
    return failureStatus(error) === 412 || error?.name === 'ConditionalRequestConflict';
}

/** Turns a refused If-Match into `WriteConflict`, which the editor answers with Reload or Overwrite.
 *  Only a write that sent one: any other 412 is the server's own and is reported as it is. */
export function writeConflictOn412<T>(ifMatch: string | undefined): MonoTypeOperatorFunction<T> {
    return ifMatch
        ? catchError(error => throwError(() => isWriteConflict(error) ? new WriteConflict() : error))
        : identity;
}

/** An ETag that If-Match can match, or undefined. A weak one (`W/"…"`) never matches under the
 *  strong comparison If-Match uses (RFC 9110 § 13.1.1), so a save sent with it would always fail. */
export function strongEtag(etag: string | null | undefined): string | undefined {
    return etag && !etag.startsWith('W/') ? etag : undefined;
}

/** The HTTP status of a storage failure, whatever shape it came in: an HttpErrorResponse or a
 *  WebDAV error (`status`), or an AWS SDK error (`$metadata.httpStatusCode`). */
export function failureStatus(error: any): number | undefined {
    const status = error?.$metadata?.httpStatusCode ?? error?.status;
    return typeof status === 'number' ? status : undefined;
}
