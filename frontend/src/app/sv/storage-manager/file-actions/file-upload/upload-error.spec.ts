import { HttpErrorResponse } from '@angular/common/http';
import { buildUploadError, mapUploadError } from './upload-error';
import { CorsBlockedError, EtagUnreadableError, PresignMismatchError } from '../../service/multipart-errors';
import { HostGrantDeniedError } from '../../../../service/client-token';

// The upload request is typed HttpRequest<S3Object>, so Angular tries to JSON-parse
// S3's XML error body, fails, and parks the raw text at error.error.text.
function s3HttpError(status: number, xml: string): HttpErrorResponse {
    return new HttpErrorResponse({
        status,
        statusText: 'error',
        url: 'https://bucket.s3.amazonaws.com/key',
        error: { error: new SyntaxError('Unexpected token <'), text: xml },
    });
}

function s3Xml(code: string, message = ''): string {
    return `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`;
}

describe('mapUploadError', () => {

    // The dialog's Retry re-runs the upload, which asks Chrome for the host permission
    // again — so a refusal offered as retryable is an invitation to the same dialog.
    describe('a host permission the user declined', () => {
        it('is not retryable, and names the host', () => {
            const result = mapUploadError(new HostGrantDeniedError('s3.example.com'));

            expect(result.code).toBe('HOST_NOT_GRANTED');
            expect(result.retryable).toBe(false);
            expect(result.message).toContain('s3.example.com');
        });

        // It has no status and is not a fetch failure, so it used to land on UNKNOWN.
        it('does not read as an unknown failure', () => {
            expect(mapUploadError(new HostGrantDeniedError('s3.example.com')).code).not.toBe('UNKNOWN');
        });
    });

    describe('web build — HttpErrorResponse carrying an XML body', () => {
        // The provider's own limit is not knowable from the error — it may be the 5 GiB
        // single-PUT cap, S3's 5 TiB object ceiling, or something a given S3-compatible
        // provider enforces instead. Only preflight knows a ceiling, because it sets one.
        it('maps EntityTooLarge to a non-retryable SIZE_REJECTED without asserting a limit', () => {
            const result = mapUploadError(s3HttpError(400, s3Xml('EntityTooLarge')));
            expect(result.code).toBe('SIZE_REJECTED');
            expect(result.retryable).toBe(false);
            expect(result.message).not.toContain('5 TB');
            expect(result.message).not.toContain('5 GB');
        });

        // S3 reports an outlived presigned URL as AccessDenied whose *message* is
        // "Request has expired". Mapping on the code alone would call this a
        // permissions problem and hide the Retry button on a retryable failure.
        it('maps an expired presigned link to a retryable LINK_EXPIRED despite the AccessDenied code', () => {
            const result = mapUploadError(s3HttpError(403, s3Xml('AccessDenied', 'Request has expired')));
            expect(result.code).toBe('LINK_EXPIRED');
            expect(result.retryable).toBe(true);
        });

        // The backend signed this link, so the device clock is not the one that is wrong.
        it('maps RequestTimeTooSkewed on a presigned PUT to LINK_EXPIRED, not the device clock', () => {
            const result = mapUploadError(s3HttpError(403, s3Xml('RequestTimeTooSkewed')));
            expect(result.code).toBe('LINK_EXPIRED');
            expect(result.retryable).toBe(true);
        });

        it('maps a plain AccessDenied to a non-retryable ACCESS_DENIED', () => {
            const result = mapUploadError(s3HttpError(403, s3Xml('AccessDenied', 'Access Denied')));
            expect(result.code).toBe('ACCESS_DENIED');
            expect(result.retryable).toBe(false);
        });

        it('maps NoSuchBucket to a non-retryable NO_SUCH_BUCKET', () => {
            const result = mapUploadError(s3HttpError(404, s3Xml('NoSuchBucket')));
            expect(result.code).toBe('NO_SUCH_BUCKET');
            expect(result.retryable).toBe(false);
        });

        it('maps status 0 to a retryable NETWORK', () => {
            const result = mapUploadError(new HttpErrorResponse({
                status: 0, statusText: 'Unknown Error', error: new ProgressEvent('error'),
            }));
            expect(result.code).toBe('NETWORK');
            expect(result.retryable).toBe(true);
        });

        it('maps 401 to a non-retryable AUTH', () => {
            const result = mapUploadError(new HttpErrorResponse({ status: 401, statusText: 'Unauthorized' }));
            expect(result.code).toBe('AUTH');
            expect(result.retryable).toBe(false);
        });

        /**
         * AUTH's sentence is written for a Stream Vessel account: "Session expired — sign
         * in again", which NotAuthorizedInterceptor makes true by starting the login flow.
         * A connector that authenticates on its own has no such session and no such flow,
         * so the sentence names a recovery that does not exist for it.
         *
         * Rather than teach this map which connectors exist, it honours the userFacing
         * marker an error may already carry. The CODE is still whatever classify decided,
         * so retryability and the analytics fields do not move — only the wording does.
         */
        it('lets an error that carries its own user-facing wording keep it', () => {
            const rejected = Object.assign(new Error('The stored password was rejected.'), { status: 401, svUserFacing: true });

            const result = mapUploadError(rejected);

            expect(result.message).toBe('The stored password was rejected.');
            expect(result.code).toBe('AUTH');
            expect(result.retryable).toBe(false);
        });

        it('ignores the marker on an error whose message is empty', () => {
            const blank = Object.assign(new Error(''), { status: 401, svUserFacing: true });

            expect(mapUploadError(blank).message).toBe('Session expired — sign in again');
        });

        // A bare 413 (no S3 XML body) means some intermediary - not S3 - rejected the
        // request: e.g. a self-hosted MinIO/R2/B2 endpoint behind a reverse proxy with
        // its own client_max_body_size. We don't know that limit, so this must not
        // reuse TOO_LARGE's "larger than 5 TB" message, which would just be false for
        // e.g. a 150 MB file.
        it('maps a bare 413 to a non-retryable SIZE_REJECTED without asserting a specific limit', () => {
            const result = mapUploadError(new HttpErrorResponse({ status: 413, statusText: 'Payload Too Large' }));
            expect(result.code).toBe('SIZE_REJECTED');
            expect(result.retryable).toBe(false);
            expect(result.message).not.toContain('5 TB');
        });

        it('treats a 413 carrying an EntityTooLarge body the same as a bare one', () => {
            const result = mapUploadError(s3HttpError(413, s3Xml('EntityTooLarge')));
            expect(result.code).toBe('SIZE_REJECTED');
            expect(result.message).not.toContain('5 TB');
        });

        it('maps 5xx to a retryable SERVER carrying the status', () => {
            const result = mapUploadError(new HttpErrorResponse({ status: 503, statusText: 'Service Unavailable' }));
            expect(result.code).toBe('SERVER');
            expect(result.message).toContain('HTTP 503');
            expect(result.retryable).toBe(true);
        });

        it('falls back to UNKNOWN for an unmapped status', () => {
            expect(mapUploadError(s3HttpError(418, s3Xml('ImATeapot'))).code).toBe('UNKNOWN');
        });
    });

    describe('extension build — AWS SDK v3 errors', () => {
        it('maps EntityTooLarge from the SDK error name', () => {
            const err = Object.assign(new Error('too large'), {
                name: 'EntityTooLarge', $metadata: { httpStatusCode: 400 },
            });
            expect(mapUploadError(err).code).toBe('SIZE_REJECTED');
        });

        it('maps a fetch TypeError to NETWORK', () => {
            expect(mapUploadError(new TypeError('Failed to fetch')).code).toBe('NETWORK');
        });

        it('maps HostNameError to NETWORK', () => {
            const err = Object.assign(new Error('bad host'), { name: 'HostNameError' });
            expect(mapUploadError(err).code).toBe('NETWORK');
        });

        it('reads the status from $metadata when the name is not a known S3 code', () => {
            const err = Object.assign(new Error('boom'), {
                name: 'InternalError', $metadata: { httpStatusCode: 500 },
            });
            const result = mapUploadError(err);
            expect(result.code).toBe('SERVER');
            expect(result.message).toContain('HTTP 500');
        });

        it('maps RequestTimeTooSkewed to a retryable CLOCK_SKEW that points at the clock', () => {
            const err = Object.assign(new Error('clock skew'), {
                name: 'RequestTimeTooSkewed', $metadata: { httpStatusCode: 403 },
            });
            const result = mapUploadError(err);
            expect(result.code).toBe('CLOCK_SKEW');
            expect(result.message).toMatch(/clock/i);
            expect(result.retryable).toBe(true);
        });

        // Extension-mode uploads aren't presigned, so there's no XML body to read the
        // "Request has expired" phrase from — it can only show up in err.message here.
        it('maps an SDK error whose message reports an expired request to LINK_EXPIRED', () => {
            const err = Object.assign(new Error('Request has expired'), { name: 'AccessDenied' });
            const result = mapUploadError(err);
            expect(result.code).toBe('LINK_EXPIRED');
            expect(result.retryable).toBe(true);
        });
    });

    it('describes a status-less unknown error using its message', () => {
        const result = mapUploadError(new Error('something odd'));
        expect(result.code).toBe('UNKNOWN');
        expect(result.message).toContain('something odd');
    });

    it('marks a truncated message with an ellipsis so it does not read as complete', () => {
        const result = mapUploadError(new Error('x'.repeat(200)));
        expect(result.message).toContain('x'.repeat(120) + '…');
        expect(result.message).not.toContain('x'.repeat(121));
    });

    it('does not append an ellipsis when the message was not truncated', () => {
        const result = mapUploadError(new Error('short message'));
        expect(result.message).toContain('short message');
        expect(result.message).not.toContain('…');
    });

    it('handles a null error without throwing', () => {
        expect(mapUploadError(null).code).toBe('UNKNOWN');
    });

    describe('diagnostics carried to analytics', () => {
        it('reports the S3 code and status from an XML error body', () => {
            const result = mapUploadError(s3HttpError(403, s3Xml('AccessDenied', 'Access Denied')));
            expect(result.s3Code).toBe('AccessDenied');
            expect(result.httpStatus).toBe(403);
        });

        it('reports the SDK error name as the S3 code', () => {
            const err = Object.assign(new Error('gone'), {
                name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 },
            });
            const result = mapUploadError(err);
            expect(result.s3Code).toBe('NoSuchBucket');
            expect(result.httpStatus).toBe(404);
        });

        it('reports no S3 code for an HTTP error with no S3 body', () => {
            const result = mapUploadError(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));
            expect(result.s3Code).toBeUndefined();
            expect(result.httpStatus).toBe(500);
        });

        it('reports the code the backend names on a multipart rejection', () => {
            const err = new HttpErrorResponse({
                status: 400, error: { status: 400, error: 'Bad Request', s3ErrorCode: 'InvalidPart' },
            });
            expect(mapUploadError(err).s3Code).toBe('InvalidPart');
        });

        // The SDK's retry path attaches $metadata to failures that never reached the
        // service, and their names are transport names, not S3 codes.
        it('reports no S3 code when $metadata carries only retry information', () => {
            const err = Object.assign(new Error('getaddrinfo ENOTFOUND'), {
                name: 'HostNameError', $metadata: { attempts: 3, totalRetryDelay: 180 },
            });
            const result = mapUploadError(err);
            expect(result.code).toBe('NETWORK');
            expect(result.s3Code).toBeUndefined();
            expect(result.httpStatus).toBeUndefined();
        });

        // Reporting 0 or -1 would read as a real status code.
        it('omits the status when the request never got a response', () => {
            const result = mapUploadError(new TypeError('Failed to fetch'));
            expect(result.httpStatus).toBeUndefined();
            expect(result.s3Code).toBeUndefined();
        });
    });
});

describe('buildUploadError', () => {
    it('builds the non-retryable TOO_LARGE used by the pre-flight guard', () => {
        const result = buildUploadError('TOO_LARGE');
        expect(result.retryable).toBe(false);
        expect(result.message).toContain('larger than 5 TB');
    });
});

describe('multipart error codes', () => {
    it('marks a CORS-blocked ETag as not retryable', () => {
        const result = buildUploadError('CORS_ETAG_BLOCKED');
        expect(result.retryable).toBe(false);
        expect(result.message).toContain('apply CORS');
    });

    // The part size is a compile-time constant, so S3 rejecting it is our bug — a
    // restart would send exactly the same parts.
    it('marks a too-small part as not retryable', () => {
        expect(buildUploadError('PART_TOO_SMALL').retryable).toBe(false);
    });

    it('marks a part mismatch as retryable, because a full restart plausibly succeeds', () => {
        expect(buildUploadError('PART_MISMATCH').retryable).toBe(true);
    });

    // A 404 from complete means the object at the key was NOT assembled from our
    // manifest: the bytes did not land. Reporting success here would silently
    // discard the upload.
    it('marks a lost completion as retryable', () => {
        expect(buildUploadError('COMPLETION_LOST').retryable).toBe(true);
    });

    it('maps the backend EntityTooSmall body to PART_TOO_SMALL', () => {
        const err = new HttpErrorResponse({
            status: 400,
            error: { status: 400, error: 'EntityTooSmall', s3ErrorCode: 'EntityTooSmall' },
        });
        expect(mapUploadError(err).code).toBe('PART_TOO_SMALL');
    });

    it('maps InvalidPart and InvalidPartOrder to PART_MISMATCH', () => {
        for (const s3ErrorCode of ['InvalidPart', 'InvalidPartOrder']) {
            const err = new HttpErrorResponse({ status: 400, error: { status: 400, error: s3ErrorCode, s3ErrorCode } });
            expect(mapUploadError(err).code).toBe('PART_MISMATCH');
        }
    });

    it('leaves a 400 with an unrecognised body to the existing classification', () => {
        const err = new HttpErrorResponse({ status: 400, error: { message: 'something else' } });
        expect(mapUploadError(err).code).toBe('UNKNOWN');
    });
});

describe('multipart failure mapping', () => {
    it('maps CorsBlockedError to CORS_ETAG_BLOCKED', () => {
        expect(mapUploadError(new CorsBlockedError('hopeless')).code).toBe('CORS_ETAG_BLOCKED');
    });

    // The backend answers 404 when it cannot confirm the object at the key was assembled from
    // this manifest. That means the bytes did NOT land — reporting success would discard them.
    it('maps a 404 from the completion endpoint to COMPLETION_LOST', () => {
        const err = new HttpErrorResponse({
            status: 404,
            url: 'https://app.test/be/api/s3/object/multipart/complete?uploadId=u-1',
        });
        expect(mapUploadError(err).code).toBe('COMPLETION_LOST');
    });

    it('does not treat a 404 from any other endpoint as a lost completion', () => {
        const err = new HttpErrorResponse({ status: 404, url: 'https://app.test/be/api/s3/object' });
        expect(mapUploadError(err).code).not.toBe('COMPLETION_LOST');
    });

    // An unreadable ETag IS the CORS problem — the part uploaded fine, so the network is
    // provably up. It reaches here when the repair could not run (e.g. the connection was
    // unreadable); without a branch it falls through to UNKNOWN, whose message appends the
    // raw internal string and shows it to the user.
    it('maps EtagUnreadableError to CORS_ETAG_BLOCKED', () => {
        const result = mapUploadError(new EtagUnreadableError());
        expect(result.code).toBe('CORS_ETAG_BLOCKED');
        expect(result.message).not.toContain('response header');
    });

    it('maps a presign mismatch to a retryable PART_MISMATCH', () => {
        const result = mapUploadError(new PresignMismatchError());
        expect(result.code).toBe('PART_MISMATCH');
        expect(result.retryable).toBe(true);
    });

    it.each([
        ['the backend\'s NameTaken refusal', 409, { status: 409, fieldErrors: [{ field: null, errorCode: 'NameTaken' }] }],
        ['the storage refusing to write over a file through If-None-Match', 412, '<Error><Code>PreconditionFailed</Code></Error>'],
    ])('reads %s as a name already there, which no retry can change', (_, status, error) => {
        const result = mapUploadError(new HttpErrorResponse({ status, error }));
        expect([result.code, result.retryable, result.message])
            .toEqual(['NAME_TAKEN', false, 'A file with this name is already there. Rename yours and upload it again']);
    });
});
