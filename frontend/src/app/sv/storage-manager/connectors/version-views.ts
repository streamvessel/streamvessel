import mime from 'mime';
import { map, Observable, of, switchMap, throwError } from 'rxjs';
import { ConnectionScope, ShownVersion } from '../common/connection-scope';
import { getFileNameFromPath } from '../common/key-path';
import { ExplorerItem } from '../common/explorer-item';
import { VersionRef } from '../service/dto/object-version';
import { UnsupportedByConnector } from '../service/dto/unsupported-by-connector';
import { ItemCapabilities } from './capabilities';
import { Connector } from './connector';
import { DEFAULT_CONNECTOR } from './connector-id';
import { imageUrl } from '../common/object-url';

/** What an older version may do in the viewer: be looked at and saved elsewhere, nothing more. */
const OLD_VERSION_CAPABILITIES: ItemCapabilities = Object.freeze({
    editText: false, rename: false, move: false, delete: false, trash: false, properties: false,
    restore: false, history: false, share: false, write: false,
});

/** The viewer's read-only chip for an older version. */
export function oldVersionReason(version: ShownVersion): string {
    return `${version.label} · read-only`;
}

const lacks = (scope: ConnectionScope, method: string): Observable<never> =>
    throwError(() => new UnsupportedByConnector(method, scope.connector ?? DEFAULT_CONNECTOR));

/**
 * A URL a page element can load one version from: its signed link, or where the page cannot load
 * that (a device's plain http endpoint), the version read here into a URL the caller revokes. An
 * SVG read here becomes a data: URL, as the viewer's images do, so it never runs on the app's origin.
 */
export function versionMediaUrl(connector: Connector, scope: ConnectionScope, ref: VersionRef): Observable<string> {
    if (!connector.versionLink || !connector.versionStream) {
        return lacks(scope, 'versionLink');
    }
    const stream = connector.versionStream.bind(connector);
    const type = mime.getType(getFileNameFromPath(ref.key));
    const readHere: Observable<string> = stream(scope, ref).pipe(
        switchMap(body => new Response(body as ReadableStream).blob()),
        switchMap((blob: Blob) => imageUrl(type ? blob.slice(0, blob.size, type) : blob)));
    return connector.versionLink(scope, ref, 'media').pipe(switchMap((link: string | undefined) => link ? of(link) : readHere));
}

/**
 * `connector` showing one file at an older version, for a scope that carries `version`. Every read
 * of that file goes to the connector's version methods, and every change to it is refused, so the
 * viewer, the editor, the previews and a download all get the version without knowing it. A
 * connector without a version method refuses that read rather than show the current bytes as an
 * old version. Every other file is the connector's, as it is now: a Markdown file's images are today's.
 */
export function atVersion(connector: Connector, version: ShownVersion): Connector {
    // Only the ref goes on to the connector, not the label.
    const ref: VersionRef = { key: version.key, versionId: version.versionId };
    const isShown = (id: string) => id === version.key;
    const readOnly = (): Observable<never> =>
        throwError(() => new Error('An older version cannot be changed. Restore it to make it the current file.'));

    const views: Partial<Connector> = {
        readOnlyPlace: oldVersionReason(version),
        itemCapabilities(item: ExplorerItem) {
            return isShown(item.id) ? { ...connector.itemCapabilities(item), ...OLD_VERSION_CAPABILITIES } : connector.itemCapabilities(item);
        },
        // The version is the file itself, never a stand-in for another.
        viewAs(item: ExplorerItem) {
            return isShown(item.id) ? undefined : connector.viewAs?.(item);
        },
        readFile(scope: ConnectionScope, id: string) {
            if (!isShown(id)) { return connector.readFile(scope, id); }
            return connector.readVersion ? connector.readVersion(scope, ref) : lacks(scope, 'readVersion');
        },
        downloadStream(scope: ConnectionScope, id: string) {
            if (!isShown(id)) { return connector.downloadStream(scope, id); }
            return connector.versionStream ? connector.versionStream(scope, ref) : lacks(scope, 'versionStream');
        },
        mediaUrl(scope: ConnectionScope, id: string) {
            if (!isShown(id)) { return connector.mediaUrl(scope, id); }
            return versionMediaUrl(connector, scope, ref).pipe(map(presignedLink => ({ presignedLink })));
        },
        streamingUrl(scope: ConnectionScope, id: string) {
            if (!isShown(id)) { return connector.streamingUrl ? connector.streamingUrl(scope, id) : of(undefined); }
            return connector.versionLink ? connector.versionLink(scope, ref, 'media') : lacks(scope, 'versionLink');
        },
        // No link where the page cannot save from one: the downloader then reads `downloadStream`.
        saveUrl(scope: ConnectionScope, id: string) {
            if (!isShown(id)) { return connector.saveUrl ? connector.saveUrl(scope, id) : of(undefined); }
            return connector.versionLink ? connector.versionLink(scope, ref, 'download') : of(undefined);
        },
        tabUrl(scope: ConnectionScope, id: string) {
            if (!isShown(id)) { return connector.tabUrl ? connector.tabUrl(scope, id) : of(undefined); }
            return connector.versionLink ? connector.versionLink(scope, ref, 'tab') : lacks(scope, 'versionLink');
        },
        readHead(scope: ConnectionScope, id: string, maxBytes: number) {
            if (!isShown(id)) { return connector.readHead ? connector.readHead(scope, id, maxBytes) : undefined; }
            return connector.versionHead ? connector.versionHead(scope, ref, maxBytes) : lacks(scope, 'versionHead');
        },
        getProperties(scope: ConnectionScope, id: string) {
            if (!isShown(id)) { return connector.getProperties(scope, id); }
            return connector.versionProperties ? connector.versionProperties(scope, ref) : lacks(scope, 'versionProperties');
        },
        writeFile(scope, id, body, ext, ifMatch) {
            return isShown(id) ? readOnly() : connector.writeFile(scope, id, body, ext, ifMatch);
        },
        setProperties(scope, id, properties) {
            return isShown(id) ? readOnly() : connector.setProperties(scope, id, properties);
        },
        delete(scope, id) {
            return isShown(id) ? readOnly() : connector.delete(scope, id);
        },
        share(scope, id, duration) {
            return isShown(id) ? readOnly() : connector.share(scope, id, duration);
        },
    };

    return new Proxy(connector, {
        get(target, key, receiver) {
            if (Object.prototype.hasOwnProperty.call(views, key)) { return views[key as keyof Connector]; }
            const value = Reflect.get(target, key, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}
