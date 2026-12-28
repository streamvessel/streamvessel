import { concat, defer, from, ignoreElements, map, mergeMap, Observable, retry, tap, throwError, timer } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { PART_CONCURRENCY, planParts, sliceRange } from '../../service/multipart-plan';
import { MultipartTransferRequest } from '../../service/dto/multipart';
import { AzureBlobClientService } from './azure-blob-client.service';
import { blockListXml } from './azure-xml';

const BLOCK_ATTEMPTS = 3;
/** The first wait before a block is sent again; it doubles. An object, so a spec can shorten it. */
export const BLOCK_RETRY = { baseMs: 500 };

/** Every block id of one blob must be the same length: a fixed prefix and a six-digit number. */
export function blockId(uploadId: string, blockNumber: number): string {
    return btoa(`${uploadId}-${String(blockNumber).padStart(6, '0')}`);
}

export type BlockReadings = Pick<MultipartTransferRequest, 'onProgress' | 'onPartSucceeded' | 'onPlanned'>;

/**
 * Put Block for each slice, then Put Block List in order. Emits once, when the blob is committed.
 * Unsubscribing cancels the blocks in flight; Azure drops uncommitted ones after a week.
 */
export function uploadInBlocks(client: AzureBlobClientService, scope: ConnectionScope, key: string, body: Blob,
                               contentType: string | undefined, readings: BlockReadings = {}): Observable<void> {
    return defer(() => {
        const uploadId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        const { partSize, count } = planParts(body.size);
        const numbers = Array.from({ length: count }, (_, index) => index + 1);
        readings.onPlanned?.(count);
        const blocks = from(numbers).pipe(mergeMap(number => {
            const { start, end } = sliceRange(number, partSize, body.size);
            return abortable(signal => client.send(scope.connectionId, {
                method: 'PUT', container: scope.rootId, blob: key,
                query: { comp: 'block', blockid: blockId(uploadId, number) },
                body: body.slice(start, end), signal,
            })).pipe(
                retry({
                    count: BLOCK_ATTEMPTS - 1,
                    delay: (error, attempt) => transient(error)
                        ? timer(BLOCK_RETRY.baseMs * Math.pow(2, attempt - 1)) : throwError(() => error),
                }),
                tap(() => {
                    readings.onPartSucceeded?.();
                    // fetch reports no upload progress: the block's bytes count once it has landed.
                    readings.onProgress?.(number, end - start);
                }));
        }, PART_CONCURRENCY), ignoreElements());
        const commit = abortable(signal => client.send(scope.connectionId, {
            method: 'PUT', container: scope.rootId, blob: key,
            query: { comp: 'blocklist' },
            headers: {
                'content-type': 'application/xml',
                ...(contentType ? { 'x-ms-blob-content-type': contentType } : {}),
            },
            body: blockListXml(numbers.map(number => blockId(uploadId, number))), signal,
        })).pipe(map(() => undefined));
        return concat(blocks, commit);
    });
}

/** Worth sending again: no answer, or one that says the service is busy. A refusal is not. */
function transient(error: unknown): boolean {
    // By status, not class: `azureUnreachable` is a plain Error with status 0.
    const status = (error as { status?: number } | null)?.status;
    return status === 0 || status === 408 || status === 429 || (status ?? 0) >= 500;
}

/** A request cancelled by unsubscribing, which is the Stop button. */
export function abortable<T>(send: (signal: AbortSignal) => Promise<T>): Observable<T> {
    return new Observable<T>(subscriber => {
        const controller = new AbortController();
        send(controller.signal).then(
            value => {
                subscriber.next(value);
                subscriber.complete();
            },
            error => subscriber.error(error));
        return () => controller.abort();
    });
}
