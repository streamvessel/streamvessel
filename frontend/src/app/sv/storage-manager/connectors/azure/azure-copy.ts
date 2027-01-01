import { ConnectionScope } from '../../common/connection-scope';
import { AzureBlobClientService } from './azure-blob-client.service';
import { headBlob } from './azure-head';

const FIRST_COPY_POLL_MS = 250;
const SLOWEST_COPY_POLL_MS = 5000;
const COPY_POLL_LIMIT_MS = 30 * 60 * 1000;

export interface AzureCopyOptions {
    /** An old version to copy instead of the current file. */
    versionId?: string;
    /** Conditions on the destination, and its tier. */
    headers?: Record<string, string>;
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Copy Blob within one account. Resolves only once `x-ms-copy-status` says success, because a move deletes the
 * source next, and answers with the finished copy's headers. Under SharedKey the request's own signature
 * authorises the source.
 */
export async function copyBlob(client: AzureBlobClientService, source: ConnectionScope, sourceKey: string,
                               destination: ConnectionScope, destinationKey: string,
                               options: AzureCopyOptions = {}): Promise<Headers> {
    const credentials = await client.credentials(source.connectionId);
    const started = await client.send(destination.connectionId, {
        method: 'PUT', container: destination.rootId, blob: destinationKey,
        headers: {
            'x-ms-copy-source': client.blobUrl(credentials, source.rootId, sourceKey, options.versionId),
            ...options.headers,
        },
    });
    let headers = started.headers;
    const copyId = headers.get('x-ms-copy-id');
    const deadline = Date.now() + COPY_POLL_LIMIT_MS;
    let wait = FIRST_COPY_POLL_MS;
    while (headers.get('x-ms-copy-status') === 'pending') {
        if (Date.now() > deadline) {
            throw new Error('Azure is still copying that file. It will finish on its own; open the folder again later.');
        }
        await sleep(wait);
        wait = Math.min(wait * 2, SLOWEST_COPY_POLL_MS);
        const head = await headBlob(client, destination, destinationKey);
        if (!head) {
            throw new Error('Azure could not copy that file (failed).');
        }
        if (copyId && head.headers.get('x-ms-copy-id') !== copyId) {
            // Another write's outcome is not this copy's, and a move deletes the source on success.
            throw new Error('Something else wrote that file while Azure was copying it.');
        }
        headers = head.headers;
    }
    const status = headers.get('x-ms-copy-status');
    if (!status) {
        // Hidden by a CORS rule that does not expose it: the copy may still be running.
        throw new Error('Azure did not say whether the copy finished, so the original was kept. '
            + 'The storage account\'s CORS rule must expose the x-ms-copy-status header.');
    }
    if (status !== 'success') {
        throw new Error(`Azure could not copy that file (${status}).`);
    }
    return headers;
}
