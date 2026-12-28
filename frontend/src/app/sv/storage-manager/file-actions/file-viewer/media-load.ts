import { NgZone } from '@angular/core';
import { defer, map, Observable, of, switchMap } from 'rxjs';
import mime from 'mime';
import type { Connector } from '../../connectors/connector';
import { callInsideZone, outsideZone } from '../../../../utils/zone';
import { getFileNameFromPath } from '../../common/key-path';
import { ObjectViewEvent } from './ObjectViewEvent';
import { collectChunks } from '../../common/read-to-blob';
import type { RenewLink } from '../../../common/components/viewers/media-renewal.directive';

/**
 * What a media viewer waits on. `url` is a link the element loads straight from storage, so it
 * streams; `blob` is the whole file, read where no plain link can authenticate, and progress
 * readings arrive on the way to it. The viewer makes and revokes the object URL itself, so a
 * blob that arrives after the dialog closed never becomes one.
 */
export type MediaLoad =
    // `renew` fetches a fresh link when this one expires while the file is being viewed.
    | { url: string; renew?: RenewLink }
    | { blob: Blob }
    | ReadProgress;

/** How much of a file has arrived. */
export interface ReadProgress {
    loaded: number;
    total?: number;
}

/** Undefined while the size is unknown. */
export function percentOf({ loaded, total }: ReadProgress): number | undefined {
    return total > 0 ? Math.min(100, Math.round(loaded / total * 100)) : undefined;
}

/** Readings at most this often: each one re-enters the Angular zone to redraw. */
export const PROGRESS_INTERVAL_MS = 250;

/**
 * Collects a body into a Blob of `type`, reporting the bytes read so far along the way. The
 * teardown cancels the body, so closing the viewer stops the transfer instead of draining it.
 */
export function bufferWithProgress(stream: ReadableStream<Uint8Array>, type: string, total?: number,
                                   intervalMs = PROGRESS_INTERVAL_MS): Observable<MediaLoad> {
    return new Observable<MediaLoad>(subscriber => {
        let reportedAt = 0;
        return collectChunks(stream, {
            onChunk: loaded => {
                const now = Date.now();
                if (now - reportedAt >= intervalMs) {
                    reportedAt = now;
                    subscriber.next({ loaded, total });
                }
            },
        }).pipe(map(chunks => ({ blob: new Blob(chunks, { type }) }))).subscribe(subscriber);
    });
}

/**
 * A link the media element streams from storage where the connector has one. Where it
 * has not — a request needs a header no `src` carries, or the file is extracted from an
 * archive here — the whole file is read into a Blob, with progress, since nothing else can
 * play it. Cold: nothing is requested until the viewer window subscribes.
 */
export function mediaLoad(connector: Connector, event: ObjectViewEvent, zone: NgZone): Observable<MediaLoad> {
    const scope = event.storageDescriptor;
    return defer(() => {
        const link$ = (): Observable<string | undefined> =>
            connector.streamingUrl?.(scope, event.key) ?? of(undefined);
        return link$().pipe(
            switchMap(url => url
                ? of<MediaLoad>({ url, renew: () => link$().pipe(map(fresh => {
                    if (!fresh) { throw new Error('No new link for this file'); }
                    return fresh;
                })) })
                : buffered(connector, event, zone)));
    });
}

function buffered(connector: Connector, event: ObjectViewEvent, zone: NgZone): Observable<MediaLoad> {
    const type = mime.getType(event.name ?? getFileNameFromPath(event.key)) ?? '';
    return connector.downloadStream(event.storageDescriptor, event.key).pipe(
        // The request may start with a backend call, which wants the zone; the read is a task
        // per network chunk, which must not be a change detection pass each.
        callInsideZone(zone),
        switchMap(stream => bufferWithProgress(stream, type, event.size)),
        outsideZone(zone),
    );
}
