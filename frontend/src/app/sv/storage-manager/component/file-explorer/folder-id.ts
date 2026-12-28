import { ConnectionScope, toAbsoluteKey } from '../../common/connection-scope';
import { folderDisplayName } from '../../common/archive/archive-path';
import { scopeRootLabel } from './explorer-mappers';
import { DEFAULT_CONNECTOR } from '../../connectors/connector-id';

/**
 * Reads a stored or URL-supplied location as a folder id, accepting both the older
 * scope-relative slash-free form and the id form.
 *
 * Idempotent by construction: an id already ends in '/' and already starts at the scope
 * root, so re-reading one is a no-op. That is what lets the persisted stores converge
 * without a migration pass.
 */
export function toFolderId(sd: ConnectionScope, stored: string): string {
    const scopeRoot = toAbsoluteKey(sd, '');
    if (stored === '') { return scopeRoot; }
    if (stored.endsWith('/') && stored.startsWith(scopeRoot)) { return stored; }
    return toAbsoluteKey(sd, `${stored}/`);
}

/** A folder as a message names it: scope-relative, `a.zip › css` inside an archive, '' at the root. */
export function toDisplayName(sd: ConnectionScope, folderId: string): string {
    const scopeRoot = toAbsoluteKey(sd, '');
    return folderDisplayName(folderId.startsWith(scopeRoot) ? folderId.slice(scopeRoot.length) : folderId);
}

/**
 * `toDisplayName`, with the scope root named as the folder tree names it. Only where that is a
 * name (a bucket, a scope folder, a `rootName`), not an id such as Zoom's `me`: '' otherwise.
 */
export function toPlaceName(sd: ConnectionScope, folderId: string): string {
    const atRoot = folderId === '' || folderId === toAbsoluteKey(sd, '');
    if (!atRoot) { return toDisplayName(sd, folderId); }
    const named = sd.rootPrefix || sd.rootName || (sd.connector ?? DEFAULT_CONNECTOR) === 's3';
    return sd.rootId && named ? scopeRootLabel(sd) : '';
}

/** The scope-relative, slash-free form — what the breadcrumb and node testids render. */
export function toDisplayPrefix(sd: ConnectionScope, folderId: string): string {
    const scopeRoot = toAbsoluteKey(sd, '');
    const relative = folderId.startsWith(scopeRoot) ? folderId.slice(scopeRoot.length) : folderId;
    return relative.replace(/\/$/, '');
}
