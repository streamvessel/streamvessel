import { NgZone } from '@angular/core';
import { Observable, switchMap } from 'rxjs';
import { Connector } from '../connectors/connector';
import { ConnectionScope } from './connection-scope';
import { readHeadToBlob } from './read-to-blob';
import { callInsideZone, outsideZone } from '../../../utils/zone';

/**
 * The first `maxBytes` of a file: the connector's ranged read where it has one, otherwise its
 * download stream, cancelled once enough has arrived.
 */
export function readHead(connector: Connector, scope: ConnectionScope, id: string, maxBytes: number,
                         zone: NgZone): Observable<Blob> {
    return connector.readHead?.(scope, id, maxBytes) ?? readDownloadHead(connector, scope, id, maxBytes, zone);
}

/**
 * The first `maxBytes` of a file's download: the stored bytes on every connector, read in one plain
 * request (never a range), and cancelled once enough has arrived. `onChunk` hears the running total,
 * outside the zone.
 */
export function readDownloadHead(connector: Connector, scope: ConnectionScope, id: string, maxBytes: number,
                                 zone: NgZone, onChunk?: (read: number) => void): Observable<Blob> {
    return connector.downloadStream(scope, id).pipe(
        callInsideZone(zone),
        switchMap(stream => readHeadToBlob(stream, maxBytes, onChunk)),
        outsideZone(zone),
    );
}

/** Text from the start of a file. A character the cut split in two is left off, not mangled. */
export async function decodeHead(head: Blob): Promise<string> {
    return new TextDecoder().decode(await head.arrayBuffer(), { stream: true });
}
