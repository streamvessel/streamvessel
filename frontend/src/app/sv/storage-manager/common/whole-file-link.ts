import { NgZone } from '@angular/core';
import { defer, map, Observable, of, switchMap } from 'rxjs';
import { Connector } from '../connectors/connector';
import { desktopApp } from '../../../service/target';
import { isArchivePath } from './archive/archive-path';
import { ConnectionScope } from './connection-scope';
import { tabSafeType } from './file-types';
import { readDownloadHead } from './read-head';

/**
 * A link to the whole file: the bucket's own URL where the connector can sign one, which the browser
 * fetches by itself, or else `mediaUrl`'s, which may read the whole file into an object URL first.
 */
export function wholeFileLink(connector: Connector, scope: ConnectionScope, id: string): Observable<string> {
    return defer(() => connector.streamingUrl?.(scope, id) ?? of(undefined)).pipe(switchMap(url => url
        ? of(url)
        // Deferred: some connectors start reading on the call.
        : defer(() => connector.mediaUrl(scope, id)).pipe(map(({ presignedLink }) => presignedLink as string))));
}

/** The type a tab may show the file as, by its id or, where that names no file, its name. */
function tabType(id: string, name: string | undefined): string | undefined {
    return tabSafeType(id) ?? tabSafeType(name);
}

/** Whether the connector may have a link of its own for this item: known before asking it. */
export function mayHaveOwnLink(connector: Connector, scope: ConnectionScope, id: string): boolean {
    return !isArchivePath(id) && !!(connector.tabUrl || connector.streamingUrl)
        && (connector.signsLinks?.(scope) ?? true);
}

/**
 * Whether Open in new tab would show the file, known before the click. Not one a tab may not show:
 * its link only downloads it, which Download does. In the desktop app, only a file with a link of
 * its own: the system browser cannot open an object URL.
 */
export function opensInTab(connector: Connector, scope: ConnectionScope, id: string,
                           name: string | undefined): boolean {
    return !!tabType(id, name) && (!desktopApp() || mayHaveOwnLink(connector, scope, id));
}

/** The connector's own link for a tab, or undefined where the app has to read the file (`tabObjectUrl`). */
export function tabLink(connector: Connector, scope: ConnectionScope, id: string): Observable<string | undefined> {
    return defer(() => connector.tabUrl?.(scope, id) ?? of(undefined)).pipe(
        switchMap(url => url ? of(url) : connector.streamingUrl?.(scope, id) ?? of(undefined)));
}

/**
 * An object URL of the file read whole, for a tab, or undefined for a file no tab may show.
 * `onRead` hears how much has arrived, outside the zone.
 *
 * Security: an object URL has the app's own origin, so a page or an SVG opened there would run its
 * scripts as the signed-in user. One is made only for a passive file (`tabSafeType`) and typed so,
 * whatever the storage or the bytes say; anything else is not even read.
 */
export function tabObjectUrl(connector: Connector, scope: ConnectionScope, id: string, name: string | undefined,
                             zone: NgZone, onRead?: (read: number) => void): Observable<string | undefined> {
    const type = tabType(id, name);
    // No limit: the whole file.
    return !type ? of(undefined) : readDownloadHead(connector, scope, id, Infinity, zone, onRead).pipe(
        map(blob => URL.createObjectURL(blob.slice(0, blob.size, type))));
}
