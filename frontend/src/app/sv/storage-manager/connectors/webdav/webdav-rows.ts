import type { FileStat } from 'webdav';
import { S3Object } from '../../service/dto/s3-object';
import { ConnectionScope } from '../../common/connection-scope';
import { asFolderKey } from '../../common/folder-key';
import { PlacePermission } from '../../common/access-level';
import { userFacing } from '../../../../service/user-facing-error';

/**
 * What every WebDAV row reports: the connection's own ceiling, whatever that is.
 *
 * Until the writes landed this was the constant 'NONE', because capabilities() cannot
 * express "cannot write" — there is no 'upload' or 'createFolder' member in
 * ActionCapability — and folderPermission alone is read by the two-pane Explorer and by
 * NOTHING under component/s3-explorer, which is the default view. The row stamps are what
 * reach the item menu, the drop directive, the folder tree and the properties dialog.
 *
 * The seam stays now that the constant is gone, and pointing it at `scope.permission` is
 * what makes it honest rather than inert. For a connection stored on this device that is
 * undefined — "a connection nobody restricted", which canWrite reads as writable, exactly
 * as S3's local rows are unstamped — and for a shared one it is the level the share
 * carries, so a read-only share gates every row without this file needing to know that
 * sharing exists.
 *
 * One function, so a folder just created and a file just saved are stamped the way the
 * listing beside them is. Asserted in webdav-rows.spec.ts against toS3Objects' own output.
 */
function stampOf(scope: ConnectionScope): PlacePermission | undefined {
    return scope.permission;
}

/** The server answered with a path outside the connection's base collection. */
export class EscapedWebDavHref extends Error {
    constructor(readonly path: string) {
        // The path is NOT interpolated, though it is the one detail an admin would want.
        // It is chosen by the server, and userFacing() sends this message verbatim into a
        // toast — so interpolating it lets the server write the sentence the user reads,
        // and a path is free text. The diagnosis stands without it; `path` is still on the
        // error for logs and specs.
        super('The server answered with a path outside this connection. '
            + 'This usually means the address is behind a proxy that rewrites paths.');
        this.name = 'EscapedWebDavHref';
        // The message names the misconfiguration and where to look; without this the
        // Explorer replaces it with "Could not load this folder." and the admin gets
        // nothing to act on.
        userFacing(this);
    }
}

/**
 * `stat.filename` is base-relative and already decoded. The connection base is exactly what
 * an absolute key is relative to, so stripping the leading slash gives the id — the
 * connector never calls toAbsoluteKey (spec § 2).
 */
export function toS3Objects(stats: FileStat[], scope: ConnectionScope,
                            parentId: string): S3Object[] {
    const self = trim(parentId);
    return stats
        .map(stat => ({ stat, key: keyOf(stat) }))
        // Belt-and-braces: the library already drops the requested collection from its own
        // result (measured), so this only catches a server whose href slashing disagrees
        // with the request path.
        .filter(({ key }) => trim(key) !== self)
        .map(({ stat, key }) => ({
            bucket: scope.rootId,
            key,
            // Number.isFinite, not `?? 0`: a present-but-empty getcontentlength parses to
            // NaN, which would reach the size column and the sort comparator.
            size: Number.isFinite(stat.size) ? stat.size : 0,
            lastModified: stat.lastmod ?? '',
            permission: stampOf(scope),
        }));
}

/**
 * The row that answers FOR the listed folder rather than for anything in it.
 *
 * It has to be synthesised because the library removes the real one: getDirectoryContents
 * filters the requested collection out of its own result unless includeSelf is passed.
 * Without it `mapListing` has no `folderPermission` to lift, so `ExplorerService.applyListing`
 * leaves the listed node unstamped in the tree-table and `FileListComponent` falls back to the
 * connection maximum in the two-pane — and canWrite(undefined) is true, so the folder offers
 * Upload, New folder, Paste and a drop target on a connector refusing all four.
 *
 * mapListing recognises it by `name === ''` and lifts it into folderPermission rather than
 * rendering it, so it is never a duplicate row.
 *
 * ONLY list() prepends this. listPaged must not see it: its key is the collection being
 * walked, which would be re-queued as its own child forever, and at the scope root its key
 * is '' — which ends in no slash and would land in `files` as a nameless search result.
 */
export function markerFor(scope: ConnectionScope, parentId: string): S3Object {
    // Normalised here rather than trusted from the caller. S3 does the same at its own
    // boundary (createPrefixFromPath), and the two callers of this disagreed once already:
    // the tree-table used to pass a slash-free path and the two-pane a slashed one, and
    // mapListing only happened to recognise both. A marker keyed 'docs' against a listing
    // of 'docs/' silently stops being a marker and becomes a row.
    const key = !parentId ? '' : parentId.replace(/\/+$/, '') + '/';
    return { bucket: scope.rootId, key, size: 0, lastModified: '', permission: stampOf(scope) };
}

/**
 * The row a just-created folder is, for the tree insert that follows it.
 *
 * Carries the same permission stamp a listed row does — deliberately one constant, so the
 * commit that turns writes on moves every row in this file at once rather than leaving a
 * freshly created folder readable on a connector that is now writable, or the reverse.
 */
export function createdFolderRow(scope: ConnectionScope, key: string): S3Object {
    return {
        bucket: scope.rootId,
        key: asFolderKey(key),
        size: 0,
        lastModified: new Date().toUTCString(),
        permission: stampOf(scope),
    };
}

/**
 * The row a just-written FILE is, for the caller that redraws it.
 *
 * Same constant as every other row here, for the same reason createdFolderRow gives: one
 * commit turns writes on, and a file saved from the editor must not come back stamped
 * differently from the one the listing showed a moment earlier.
 *
 * `size` is the bytes we sent rather than anything the server reported. A PUT answers 201
 * or 204 with no body and no length, and re-statting the file to learn a number the caller
 * only shows would cost a round trip per save.
 */
export function writtenFileRow(scope: ConnectionScope, key: string, size: number): S3Object {
    return {
        bucket: scope.rootId,
        key: (key ?? '').replace(/^\/+/, ''),
        size,
        lastModified: new Date().toUTCString(),
        permission: stampOf(scope),
    };
}

function keyOf(stat: FileStat): string {
    const path = (stat.filename ?? '').replace(/^\/+/, '');
    assertContained(path);
    const bare = path.replace(/\/+$/, '');
    return stat.type === 'directory' ? bare + '/' : bare;
}

/**
 * The library's relative path has '..' segments for an href that is not a descendant of the base
 * rather than failing, and Nextcloud sends root-absolute hrefs — so a subdirectory install
 * behind a rewriting proxy yields ids that escape the connection. Those segments survive
 * encoding and joinURL, so the request would go out authenticated at a path the user never
 * granted. Fail the listing loudly: a silent row-drop hides a misconfiguration the user has
 * to fix, and `basename` on an escaped row reads perfectly innocently.
 *
 * Measured: the number of '..' segments varies with the base's depth, so match a SEGMENT
 * rather than counting. Where a proxy strips a path prefix it is the collection's OWN
 * self-entry that escapes first.
 */
function assertContained(path: string): void {
    if (path === '..' || path.startsWith('../') || path.includes('/../') || path.endsWith('/..')) {
        throw new EscapedWebDavHref(path);
    }
}

/** Compares keys without caring whether either end carries a trailing slash. */
function trim(key: string): string {
    return (key ?? '').replace(/^\/+/, '').replace(/\/+$/, '');
}
