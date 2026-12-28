import { userFacing } from '../../../../service/user-facing-error';
import { encodePathSegments } from '../../common/encode-path-segments';

/**
 * File bytes bypass the `webdav` library deliberately.
 *
 * `putFileContents` cannot carry a `File` — `requestDataToFetchBody` JSON-serialises it to
 * `"{}"`, and forcing past the length check PUTs those two bytes over the user's data — and
 * `getFileContents` buffers the whole file rather than streaming it. `client.getHeaders()`
 * returns a copy of the context `setupAuth` wrote `Authorization` into, so a raw request
 * authenticates identically and streams.
 *
 * Uploads reuse this seam for PUT with an `AbortSignal`, which is what makes "Stop uploading"
 * a real abort rather than a flag that suppresses an event.
 */

export function encodeDavPath(path: string): string {
    return encodePathSegments(path ?? '');
}

/**
 * What a WebDAV server says when it will not accept the stored credential.
 *
 * Every other status keeps its bare `status statusText`, because there is nothing useful
 * to say about it that the generic sentence does not already say. A 401 is different: it
 * has exactly one cause here (the password this connection holds is no longer accepted)
 * and exactly one repair (edit the connection and enter a new one), and the sentence the
 * shared S3 map would otherwise reach for — "Session expired — sign in again" — names a
 * Stream Vessel session that a WebDAV connection does not have and a login flow it never
 * takes. Marked userFacing so the toast and the upload dialog both keep this wording.
 */
const REJECTED = 'The server rejected the stored password. '
    + 'Edit the connection and enter a new app password.';

/** `.status` is what upload-error.ts and the toasts classify on. */
export function davError(response: Response): Error {
    // `status` is kept on the 401 too: it is what still classifies the failure as AUTH,
    // which is what keeps it out of the retryable set. Only the wording is ours.
    const error = Object.assign(
        new Error(response.status === 401 ? REJECTED : `${response.status} ${response.statusText}`.trim()),
        { status: response.status });
    return response.status === 401 ? userFacing(error) : error;
}
