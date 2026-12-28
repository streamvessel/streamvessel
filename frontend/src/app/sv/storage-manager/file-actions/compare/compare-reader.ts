import { NgZone } from '@angular/core';
import { Observable, catchError, defer, from, map, of, switchMap, throwError } from 'rxjs';
import { Connector } from '../../connectors/connector';
import { effectiveCapabilities } from '../../connectors/capabilities';
import { readDownloadHead, readHead } from '../../common/read-head';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { looksBinary, SNIFF_BYTES } from '../../common/content-sniff';
import { decodeText } from '../../common/text-encoding';
import { BrowserReadBlocked, browserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { failureStatus } from '../../service/dto/stored-file';
import { summarizeError } from '../../../../service/app-messages.service';
import { outsideZone } from '../../../../utils/zone';
import { viewerFor } from '../file-viewer/viewer-routing';
import { TEXT_GUARD_BYTES } from '../text-editor/text-guard';
import { CompareSide } from './compare-side';

/**
 * What reading one side produced. Only `text` is diffed; `bytes` is a whole file that is not text,
 * which the card can still call identical or different; the rest leave the card unable to tell.
 */
export type SideContent =
    | { kind: 'text'; text: string; bytes: Uint8Array; encoding: string; bom: boolean }
    | { kind: 'bytes'; bytes: Uint8Array }
    /** Over the editor's guard: never read in part, since a partial diff would mislead. */
    | { kind: 'too-large'; listedSizeWrong?: true }
    /** Not read at all, and why (the connector withdraws viewing it). */
    | { kind: 'unread'; reason: string }
    /** On web the browser refused a read straight from the bucket: the side shows the remedy. */
    | { kind: 'blocked'; failure: BrowserReadBlocked }
    | { kind: 'failed'; reason: string };

/** What a side reads as text: what the viewer opens in the editor, a name it does not know sniffed. */
function isText(extension: string, name: string, bytes: Uint8Array): boolean {
    const viewer = viewerFor(extension, name);
    if (viewer === 'text') { return true; }   // A known text type is not sniffed: a `.log` with NULs is still a log.
    return viewer === 'unknown' && !looksBinary(bytes.subarray(0, SNIFF_BYTES));
}

function classify(extension: string, name: string, bytes: Uint8Array): SideContent {
    if (!isText(extension, name, bytes)) { return { kind: 'bytes', bytes }; }
    const { text, encoding, bom } = decodeText(bytes);
    return { kind: 'text', text, bytes, encoding, bom };
}

/** What a side is shown as: its own file, or for a lone `.gz` or `.zst` the file inside (`viewAs`). */
export interface ShownSide {
    /** The id to read. */
    id: string;
    /** The extension that names its type and language. */
    extension: string;
    /** The stored size the card may compare: none for a stand-in, whose size is the archive's. */
    storedSize?: number;
}

export function shownAs(connector: Connector, side: CompareSide): ShownSide {
    const shown = connector.viewAs?.(side.item);
    return shown
        ? { id: shown.id, extension: shown.extension }
        : { id: side.item.id, extension: side.item.extension, storedSize: side.item.size };
}

/**
 * Reads one side whole, as the viewer would show it, outside the Angular zone, and never more than
 * the editor's guard: a side of unknown size (a `.gz` shown decompressed, a Webex transcript) is
 * read up to the guard and one byte more, and one that has that byte is too large, not cut short.
 * A lone `.gz` or `.zst` reads its inner file through `viewAs`, as View does; a file inside a zip
 * or tar reads like any other, through the connector.
 */
export function readSide(connector: Connector, side: CompareSide, zone: NgZone,
                         guard: number = TEXT_GUARD_BYTES): Observable<SideContent> {
    // A version is read through the scope that names it (`atVersion`), never the current file under its name.
    if (side.versionId && side.scope.version?.versionId !== side.versionId) {
        return of({ kind: 'unread', reason: 'This version can\'t be read here' });
    }
    const { item, scope } = side;
    const caps = effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(item));
    if (!caps.view) {
        return of({ kind: 'unread', reason: 'This file can\'t be opened here' });
    }
    const { id, extension, storedSize: size } = shownAs(connector, side);
    if (size !== undefined && size > guard) {
        return of({ kind: 'too-large' });
    }
    const underGuard = (bytes: Uint8Array): Uint8Array | 'too-large' => bytes.length > guard ? 'too-large' : bytes;
    const blobBytes = (blob: Blob) => from(blob.arrayBuffer()).pipe(map(buffer => underGuard(new Uint8Array(buffer))));
    // Deferred: a connector may start its request as it is asked, which must happen outside too.
    // A listed size can understate what is read (GitHub lists an LFS file as its pointer), so every
    // read is held to the guard again.
    const bytes$: Observable<Uint8Array | 'too-large'> = defer(() => size !== undefined
        // The file as stored, through `readFile` (on web, S3's goes through the backend, which needs
        // no CORS rule). Where it is refused (Drive) or is not the stored bytes (GitHub's text path),
        // the download is: the card's "Identical" holds only for stored bytes.
        ? connector.readFile(scope, id).pipe(
            catchError(error => error instanceof UnsupportedByConnector ? of(null) : throwError(() => error)),
            switchMap(file => file && !file.reencoded
                ? of(underGuard(file.bytes))
                : readDownloadHead(connector, scope, id, guard + 1, zone).pipe(switchMap(blobBytes))))
        : readHead(connector, scope, id, guard + 1, zone).pipe(switchMap(blobBytes)));
    return bytes$.pipe(
        map((bytes): SideContent => bytes === 'too-large'
            // Read past a listed size under the guard: that size was not the file's.
            ? size !== undefined ? { kind: 'too-large', listedSizeWrong: true } : { kind: 'too-large' }
            : classify(extension, item.name, bytes)),
        catchError(error => {
            const blocked = browserReadBlocked(error);
            if (blocked) { return of<SideContent>({ kind: 'blocked', failure: blocked }); }
            return of<SideContent>({ kind: 'failed', reason: failureStatus(error) === 404
                ? 'This file no longer exists'
                : summarizeError(error, 'Couldn\'t read this file') });
        }),
        // The read and the decode run outside, and only the answer enters the zone.
        outsideZone(zone),
    );
}
