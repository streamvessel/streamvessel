import { NgZone } from '@angular/core';
import { defer, filter, map, Observable, switchMap, take, tap } from 'rxjs';
import { FileHandle } from '../../common/directives/file-drop-area/dropped-files';
import { outsideZoneToSubscriber } from '../../../utils/zone';
import { ConnectionScope } from '../common/connection-scope';
import { getFileNameFromPath } from '../common/key-path';
import { readToBlob } from '../common/read-to-blob';
import { FileCopiedMoved } from '../file-actions/file-copy-move/FileCopiedMoved';
import { S3Object } from '../service/dto/s3-object';
import { Connector } from './connector';

export interface RelayedCopy {
    from: Pick<Connector, 'downloadStream'>;
    source: ConnectionScope;
    object: S3Object;
    to: Pick<Connector, 'upload'>;
    destination: ConnectionScope;
    destinationKey: string;
    batchId: string;
}

/**
 * One object between two storages that cannot reach each other, through the browser. Read whole into
 * memory: Connector.upload takes a File, and HttpClient cannot send a ReadableStream.
 *
 * Every byte crosses twice, in and then out, so `onProgress` hears half of the two together. It may be
 * called outside the zone.
 */
export function relayCopy({ from, source, object, to, destination, destinationKey, batchId }: RelayedCopy,
                          zone: NgZone, onProgress?: (loaded: number) => void): Observable<FileCopiedMoved> {
    // Read in the zone the queue asks from, outside it: a connector whose read can draw
    // (Drive's sign-in) enters the zone itself.
    return defer(() => {
        let read = 0;
        const report = (written: number) => onProgress?.(Math.round((read + written) / 2));
        // At once, so the row shows a bar while the source is still answering.
        report(0);
        return from.downloadStream(source, object.key).pipe(
            // Chunk by chunk, and Zone.js would answer every chunk with a change detection pass.
            switchMap(stream => readToBlob(stream, bytes => {
                read = bytes;
                report(0);
            }).pipe(outsideZoneToSubscriber(zone))),
            switchMap(blob => to.upload(destination, {
                batchId,
                storageDescriptor: destination,
                key: destinationKey,
                parentId: destination.rootId,
                fileHandle: new FileHandle('', new File([blob], getFileNameFromPath(destinationKey))),
            }, loaded => {
                if (loaded > 0) {
                    report(loaded);
                }
            }).pipe(
                tap(event => {
                    if (event.status === 'error') {
                        throw event.uploadError ?? event.error ?? new Error('Upload failed');
                    }
                }),
                filter(event => event.status === 'completed'),
                // Not object.size: what the listing reported is the source's own
                // description, and a Git LFS file lists as its pointer.
                map(() => blob.size),
            )),
        );
    }).pipe(
        map(size => ({
            sourceObject: object,
            destinationObject: {
                bucket: destination.rootId,
                key: destinationKey,
                size,
                lastModified: new Date().toISOString(),
            },
            // No move to handle: clampCrossConnectionMove already downgraded it to a copy,
            // since the two ends never share a connection id.
            moved: false,
        })),
        // One relayed object is one result. The queue runs a bounded number at a
        // time, and a job that never completes holds its place forever.
        take(1),
    );
}
