import { HttpErrorResponse } from '@angular/common/http';
import { isConnectivityError } from '../../common/connectivity-error';
import { CorsBlockedError, EtagUnreadableError, PresignMismatchError } from '../../service/multipart-errors';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { isUserFacing } from '../../../../service/user-facing-error';

/**
 * Normalized reasons an upload can fail. Both transports funnel into these: the web
 * build sees an HttpErrorResponse from a presigned PUT, the extension and desktop builds
 * see an AWS SDK v3 error from a PutObject or UploadPart command.
 */
export type UploadErrorCode =
    | 'TOO_LARGE'
    | 'SIZE_REJECTED'
    | 'LINK_EXPIRED'
    | 'CLOCK_SKEW'
    | 'ACCESS_DENIED'
    | 'NO_SUCH_BUCKET'
    | 'CORS_ETAG_BLOCKED'
    | 'PART_TOO_SMALL'
    | 'PART_MISMATCH'
    | 'COMPLETION_LOST'
    | 'NETWORK'
    | 'HOST_NOT_GRANTED'
    | 'NAME_TAKEN'
    | 'AUTH'
    | 'SERVER'
    | 'UNKNOWN';

export interface UploadError {
    code: UploadErrorCode;
    /** Shown under the file name in the progress dialog. Never reported to analytics: it
     *  can hold a bucket name, an object key or a presigned URL. */
    message: string;
    /** Gates the dialog's "Retry failed" button. */
    retryable: boolean;
    /** Reported to analytics. */
    s3Code?: string;
    httpStatus?: number;
}

const MESSAGES: Record<UploadErrorCode, string> = {
    TOO_LARGE: 'File is larger than 5 TB — S3\'s maximum object size',
    SIZE_REJECTED: 'Rejected as too large by the server',
    LINK_EXPIRED: 'Upload link expired before the transfer finished',
    CLOCK_SKEW: 'The clocks of this device and the storage server disagree — check the date and time here, then retry',
    ACCESS_DENIED: 'Access denied — check bucket permissions',
    NO_SUCH_BUCKET: 'Bucket no longer exists',
    CORS_ETAG_BLOCKED: 'Bucket CORS blocks large uploads — apply CORS for this connection',
    PART_TOO_SMALL: 'Upload chunk size was rejected — please report this',
    PART_MISMATCH: 'Upload parts did not match — try again',
    COMPLETION_LOST: 'Upload could not be completed — please try again',
    NETWORK: 'Network error — check your connection',
    HOST_NOT_GRANTED: 'Allow access to this storage host, then upload again',
    NAME_TAKEN: 'A file with this name is already there. Rename yours and upload it again',
    AUTH: 'Session expired — sign in again',
    SERVER: 'Server error',
    UNKNOWN: 'Upload failed',
};

// AUTH is not retryable: NotAuthorizedInterceptor already kicks off the login flow,
// so a Retry button would just fail again against the same dead session. Nor is
// HOST_NOT_GRANTED: a retry re-opens the permission dialog the user just declined.
const RETRYABLE: ReadonlySet<UploadErrorCode> = new Set<UploadErrorCode>([
    'LINK_EXPIRED', 'CLOCK_SKEW', 'NETWORK', 'SERVER', 'UNKNOWN', 'PART_MISMATCH', 'COMPLETION_LOST',
]);

export function buildUploadError(code: UploadErrorCode, detail?: string): UploadError {
    return {
        code,
        message: detail ? `${MESSAGES[code]} — ${detail}` : MESSAGES[code],
        retryable: RETRYABLE.has(code),
    };
}

export function mapUploadError(err: unknown): UploadError {
    const code = classify(err);
    const error = code === 'HOST_NOT_GRANTED'
        ? buildUploadError(code, (err as HostGrantDeniedError).host)
        : code === 'SERVER' || code === 'UNKNOWN'
            ? buildUploadError(code, describe(err))
            : buildUploadError(code);
    // An error already written for the reader keeps its own sentence. MESSAGES is written
    // for S3 over a Stream Vessel account — AUTH's "sign in again" is true because
    // NotAuthorizedInterceptor starts that flow — and a connector holding its own
    // credentials has neither the session nor the flow. Only the wording is taken: the
    // code still decides retryability and the reported fields, so this cannot make a
    // dead credential look retryable.
    if (isUserFacing(err)) error.message = (err as Error).message;
    const reported = diagnosticS3Code(err);
    const status = httpStatus(err);
    if (reported) error.s3Code = reported;
    if (status > 0) error.httpStatus = status;
    return error;
}

/** Reported verbatim, so the SDK's `name` is taken only when a status proves the service
 *  answered: the retry path attaches `$metadata` to DNS and timeout failures too, whose
 *  names are transport names, and a bare HttpErrorResponse would report its class name. */
function diagnosticS3Code(err: any): string {
    return xmlErrorCode(rawBody(err))
        || multipartErrorCode(err)
        || (err?.$metadata?.httpStatusCode ? text(err?.name) : '');
}

function classify(err: any): UploadErrorCode {
    // No status and not a transport failure, so it would otherwise read as UNKNOWN.
    if (err instanceof HostGrantDeniedError) {
        return 'HOST_NOT_GRANTED';
    }

    // An unreadable ETag means the part uploaded and only the header was hidden, so the bucket
    // rule is the whole story whether or not the repair got to run.
    if (err instanceof CorsBlockedError || err instanceof EtagUnreadableError) {
        return 'CORS_ETAG_BLOCKED';
    }
    if (err instanceof PresignMismatchError) {
        return 'PART_MISMATCH';
    }

    const body = rawBody(err);
    const status = httpStatus(err);

    // Someone who may only add files is refused a name already there, by the backend before it
    // signs a link (409 NameTaken), or by the storage itself on the link's If-None-Match (412).
    if (backendErrorCode(err) === 'NameTaken') {
        return 'NAME_TAKEN';
    }

    // A 404 here means the backend could not confirm the object was assembled from this
    // manifest, so the bytes did not land. It must never be read as "already completed".
    if (status === 404 && text(err?.url).includes('/object/multipart/complete')) {
        return 'COMPLETION_LOST';
    }

    // S3 reports an outlived presigned URL as AccessDenied whose message is
    // "Request has expired", so this has to be tested before the code switch or an
    // expired link would read as a permissions problem.
    if (/Request has expired/i.test(body) || /Request has expired/i.test(text(err?.message))) {
        return 'LINK_EXPIRED';
    }

    switch (multipartErrorCode(err)) {
        case 'EntityTooSmall': return 'PART_TOO_SMALL';
        case 'InvalidPart':
        case 'InvalidPartOrder': return 'PART_MISMATCH';
    }

    switch (s3Code(err, body)) {
        // The limit belongs to the provider and is not knowable from the error, so this must
        // not claim one. TOO_LARGE is preflight's alone, where the ceiling is ours to state.
        case 'EntityTooLarge': return 'SIZE_REJECTED';
        // A presigned PUT carries the backend's signing time, not this device's.
        case 'RequestTimeTooSkewed': return err instanceof HttpErrorResponse ? 'LINK_EXPIRED' : 'CLOCK_SKEW';
        case 'AccessDenied': return 'ACCESS_DENIED';
        case 'NoSuchBucket': return 'NO_SUCH_BUCKET';
        case 'PreconditionFailed':
        case 'ConditionalRequestConflict': return 'NAME_TAKEN';
    }

    // A browser fetch failure surfaces as TypeError, and S3LocalService rewraps DNS
    // failures as HostNameError — isConnectivityError already knows both shapes.
    if (isConnectivityError(err) || status === 0) return 'NETWORK';
    // A bare 413 is a proxy in front of an S3-compatible endpoint rather than S3 itself, but
    // the limit is equally unknown, so it lands on the same limit-agnostic code.
    if (status === 413) return 'SIZE_REJECTED';
    if (status === 401) return 'AUTH';
    if (status === 403) return 'ACCESS_DENIED';
    if (status >= 500) return 'SERVER';
    return 'UNKNOWN';
}

/**
 * The upload request is typed HttpRequest<S3Object> but S3 answers errors with XML.
 * Angular's JSON parse fails and parks the raw body at error.error.text; a plain
 * string body lands at error.error directly.
 */
function rawBody(err: any): string {
    const body = err?.error;
    if (typeof body === 'string') return body;
    if (typeof body?.text === 'string') return body.text;
    return '';
}

/** The backend's own error body: `{errorCode}`, or the code of its first field error. */
function backendErrorCode(err: any): string {
    const body = err?.error;
    return text(body?.errorCode) || text(body?.fieldErrors?.[0]?.errorCode);
}

/** The backend's dedicated multipart 400 body: `{status, error, s3ErrorCode}`, parsed by Angular. */
function multipartErrorCode(err: any): string {
    return text(err?.error?.s3ErrorCode);
}

function xmlErrorCode(body: string): string {
    const match = body.match(/<Code>([^<]+)<\/Code>/);
    return match ? match[1] : '';
}

function s3Code(err: any, body: string): string {
    return xmlErrorCode(body) || text(err?.name); // AWS SDK v3 puts the S3 code in `name`
}

function httpStatus(err: any): number {
    if (err instanceof HttpErrorResponse) return err.status;
    return err?.$metadata?.httpStatusCode ?? err?.status ?? -1;
}

function describe(err: any): string {
    const status = httpStatus(err);
    if (status > 0) return `HTTP ${status}`;
    const message = text(err?.message);
    return message.length > 120 ? `${message.slice(0, 120)}…` : message;
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}
