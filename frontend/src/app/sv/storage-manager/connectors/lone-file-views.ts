import { NgZone } from '@angular/core';
import { from, map, Observable, of, switchMap, throwError } from 'rxjs';
import { ConnectionScope } from '../common/connection-scope';
import { ExplorerItem } from '../common/explorer-item';
import { ArchivePath, loneFileName } from '../common/archive/archive-path';
import { decodeIfCompressed } from '../common/archive/compression';
import { isLoneFile, loneFileInside, loneFileView } from '../common/archive/lone-file';
import { mimeOf } from '../common/file-types';
import { readToBlob } from '../common/read-to-blob';
import { getFileExtension } from '../common/key-path';
import { outsideZone } from '../../../utils/zone';
import { Connector } from './connector';

/** How many views of rows whose id does not name their file a wrapper remembers. */
const UNNAMED_VIEWS = 200;

/**
 * A lone `.gz` or `.zst` viewed as the file it holds, on a connector that has no `viewAs` of its
 * own (WebDAV, GitHub, Drive, a public link; S3 has the whole archive reader). Only a lone file:
 * its bytes need one whole read and `decodeIfCompressed`, which every connector can give through
 * `downloadStream`. Browsing a zip or tar stays S3's and Azure's (`ArchiveFolders`).
 *
 * The file inside is addressed as S3 addresses it, `<key>!/<name>` (`archiveEntryId`), and only
 * that one id is answered here: a real path of the same shape would be a folder named `a.gz!`
 * holding a file named `a`. Every other call goes to the connector, and an optional method it
 * lacks stays absent, because callers fall back on its absence (`readHead`, the links).
 */
export function withLoneFileViews(connector: Connector, zone: NgZone): Connector {
    if (connector.viewAs) { return connector; }

    // A row whose id does not name its file cannot be found again from the view's id: a public link
    // to one file reads it at the id '', so its view is `!/app.log`, with no archive before the `!/`.
    // Those views are remembered as they are handed out; every other is read back from its id.
    // At most `UNNAMED_VIEWS` of them, the oldest let go first: a wrapper lives as long as the app.
    const unnamed = new Map<string, ArchivePath>();
    const inside = (id: string): ArchivePath | undefined => loneFileInside(id) ?? unnamed.get(id);
    const decoded = (scope: ConnectionScope, path: ArchivePath): Observable<ReadableStream<Uint8Array>> =>
        connector.downloadStream(scope, path.archiveKey).pipe(switchMap(stream => from(decodeIfCompressed(stream))));
    // Collected as a Blob, chunk by chunk, so the file is never joined into one buffer, and a
    // reader that goes away (the viewer closed) cancels the read rather than draining it to the end.
    // Outside the zone, as S3 reads an archive's entry: each chunk and each zstd turn is a task.
    const blobOf = (scope: ConnectionScope, path: ArchivePath): Observable<Blob> =>
        decoded(scope, path).pipe(switchMap(stream => readToBlob(stream)), outsideZone(zone));

    const views: Partial<Connector> = {
        viewAs(item: ExplorerItem) {
            const view = loneFileView(item);
            if (view && !loneFileInside(view.id)) {
                unnamed.delete(view.id);
                unnamed.set(view.id, { archiveKey: item.id, entryPath: loneFileName(item.name) });
                if (unnamed.size > UNNAMED_VIEWS) { unnamed.delete(unnamed.keys().next().value); }
            }
            return view;
        },
        // Editing a .gz or .zst as text and saving would write plain text over the compressed file.
        itemCapabilities(item: ExplorerItem) {
            const own = connector.itemCapabilities(item);
            return isLoneFile(item) || inside(item.id) ? { ...own, editText: false } : own;
        },
        downloadStream(scope: ConnectionScope, id: string) {
            const path = inside(id);
            return path ? decoded(scope, path) : connector.downloadStream(scope, id);
        },
        readFile(scope: ConnectionScope, id: string) {
            const path = inside(id);
            return path
                ? blobOf(scope, path).pipe(switchMap(blob => blob.arrayBuffer()), map(buffer => ({ bytes: new Uint8Array(buffer) })))
                : connector.readFile(scope, id);
        },
        mediaUrl(scope: ConnectionScope, id: string) {
            const path = inside(id);
            return path
                ? blobOf(scope, path).pipe(map(blob => ({
                    presignedLink: URL.createObjectURL(blob.slice(0, blob.size, mimeOf(undefined, path.entryPath))),
                })))
                : connector.mediaUrl(scope, id);
        },
    };
    // Present only where the connector has them: their absence is what callers fall back on.
    if (connector.readHead) {
        // None for the file inside: its head would cost a read of the whole archive, which on GitHub
        // fetches a whole blob or LFS object just to look at it. The viewer opens it unsniffed, and
        // the editor tests what it loads (`checkLoaded`).
        views.readHead = (scope, id, maxBytes) => inside(id) ? undefined : connector.readHead(scope, id, maxBytes);
    }
    if (connector.readRange) {
        // The file inside has no bytes of its own to read a span of: they are the archive's, compressed.
        views.readRange = (scope, id, span, size) => inside(id)
            ? throwError(() => new Error('The file inside a compressed file cannot be read in parts.'))
            : connector.readRange(scope, id, span, size);
    }
    if (connector.streamingUrl) {
        views.streamingUrl = (scope, id) => inside(id) ? of(undefined) : connector.streamingUrl(scope, id);
    }
    if (connector.tabUrl) {
        views.tabUrl = (scope, id) => inside(id) ? of(undefined) : connector.tabUrl(scope, id);
    }
    if (connector.saveUrl) {
        views.saveUrl = (scope, id) => inside(id) ? of(undefined) : connector.saveUrl(scope, id);
    }
    if (connector.item) {
        // The row of the file inside: the archive's own, renamed, with no size of its own.
        views.item = (scope, id) => {
            const path = inside(id);
            if (!path) { return connector.item(scope, id); }
            return connector.item(scope, path.archiveKey).pipe(map(row => row && {
                ...row, id, parentId: path.archiveKey, name: path.entryPath,
                extension: getFileExtension(path.entryPath), size: undefined,
            }));
        };
    }

    return new Proxy(connector, {
        get(target, key, receiver) {
            if (Object.prototype.hasOwnProperty.call(views, key)) { return views[key as keyof Connector]; }
            const value = Reflect.get(target, key, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}
