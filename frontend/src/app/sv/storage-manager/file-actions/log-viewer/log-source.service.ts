import { Injectable, NgZone } from '@angular/core';
import { map, Observable, Subscription, switchMap } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { readToBlob } from '../../common/read-to-blob';
import { callInsideZone } from '../../../../utils/zone';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { readAll } from '../../common/archive/byte-reader';
import { decodeIfCompressed } from '../../common/archive/compression';
import { azureRecordLines, inAzureArchive, LogFile, logFileBelow, looksLikeLog, walkRank } from './log-files';

/** Logpush lays a dataset out as `<dataset>/<YYYYMMDD>/<batch>`, so a dataset's batches sit one level down. */
const MAX_DEPTH = 2;
/** A walk lists at most this many folders, each a request, the last-named first (`newestFirst`). */
const MAX_FOLDERS = 400;
const LISTING_CONCURRENCY = 4;

/** A folder still to list, how far below the one the viewer opened, and its `walkRank`. */
interface Pending {
    folder: ExplorerItem;
    depth: number;
    rank: string;
}

function pathOf(folder: ExplorerItem): string {
    return folder.displayPath || folder.id;
}

/**
 * Folders by id, last first: in a layout by date (`dt=20261210/hour=14/`, `2026/12/10/`) the newest
 * first, so a long one, such as a Datadog archive's folder an hour, spends `MAX_FOLDERS` on its
 * newest days. Code-unit order, as S3 lists, whatever order a connector lists in.
 */
function newestFirst(pending: Pending[]): Pending[] {
    return pending.sort(({ folder: a }, { folder: b }) => a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** Finds log files under a folder and reads their bytes, through the connector like every other action. */
@Injectable({ providedIn: 'root' })
export class LogSource {

    constructor(private connectors: ConnectorRegistry, private zone: NgZone) {
    }

    /**
     * The log files in a folder and in its subfolders down to MAX_DEPTH, in no particular order.
     * An Azure Monitor archive is followed to its end, however deep, newest folder of every resource
     * first: a container holds one path per resource, and depth first would list only the last one's.
     * Emits once. Depth first and newest first, LISTING_CONCURRENCY listings at a time: a folder's
     * subfolders are listed ahead of its older siblings, so a dated layout with more folders than
     * MAX_FOLDERS (a Datadog archive of a year holds 365 days of 24 hours) spends them on the hours
     * of its newest days, never on day folders whose hours it then cannot list.
     */
    find(scope: ConnectionScope, folder: ExplorerItem): Observable<LogFile[]> {
        const connector = this.connectors.for(scope);
        return new Observable<LogFile[]>(subscriber => {
            const files: LogFile[] = [];
            const queue: Pending[] = [{ folder, depth: 0, rank: '~' }];
            const listings = new Subscription();
            let listed = 0;
            let running = 0;
            const next = (): void => {
                while (running < LISTING_CONCURRENCY && queue.length && listed < MAX_FOLDERS) {
                    const { folder: listing, depth } = queue.shift();
                    const subfolders: Pending[] = [];
                    listed++;
                    running++;
                    listings.add(connector.listItems(scope, listing.id).subscribe({
                        next: ({ rows }) => {
                            for (const row of rows) {
                                if (!row.isFolder) {
                                    if (looksLikeLog(row.name)) { files.push(logFileBelow(folder.displayPath, row)); }
                                } else if (depth < MAX_DEPTH || inAzureArchive(pathOf(row))) {
                                    subfolders.push({ folder: row, depth: depth + 1, rank: walkRank(pathOf(row)) });
                                }
                            }
                        },
                        error: e => subscriber.error(e),
                        complete: () => {
                            running--;
                            queue.unshift(...newestFirst(subfolders));
                            // Stable: folders outside an Azure archive all tie, and stay depth first.
                            queue.sort((a, b) => a.rank < b.rank ? 1 : a.rank > b.rank ? -1 : 0);
                            if (running === 0 && (!queue.length || listed >= MAX_FOLDERS)) {
                                subscriber.next(files);
                                subscriber.complete();
                            } else {
                                next();
                            }
                        },
                    }));
                }
            };
            next();
            return listings;
        });
    }

    /**
     * One file's bytes, decompressed. Every connector shows a lone `.log.gz` or `.json.zst`
     * decompressed through `viewAs`, S3 with its archive reader and the rest through
     * `withLoneFileViews`, and those bytes are read as View shows them. A file no view covers, as a
     * `.log.gz` inside a zip, is decoded here by its magic (`decodeIfCompressed`), which passes plain
     * bytes as they are.
     */
    read(scope: ConnectionScope, item: ExplorerItem): Observable<Uint8Array> {
        const connector = this.connectors.for(scope);
        const view = connector.viewAs?.(item);
        return connector.downloadStream(scope, view?.id ?? item.id).pipe(
            // On web this asks the backend for a link, and a 401 there sends the user to sign in,
            // which is drawn only from inside the zone.
            callInsideZone(this.zone),
            // downloadStream delivers in the zone; the read loop is a task per network chunk.
            switchMap(stream => new Observable<Blob>(subscriber =>
                this.zone.runOutsideAngular(() => readToBlob(stream).subscribe(subscriber)))),
            switchMap(blob => view ? blob.arrayBuffer().then(buffer => new Uint8Array(buffer)) : decompressed(blob)),
            map(bytes => azureRecordLines(item.name, bytes)),
        );
    }
}

async function decompressed(blob: Blob): Promise<Uint8Array> {
    return readAll(await decodeIfCompressed(blob.stream()));
}
