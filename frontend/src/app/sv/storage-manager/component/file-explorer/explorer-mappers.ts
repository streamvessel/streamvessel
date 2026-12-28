import { S3Object } from '../../service/dto/s3-object';
import { BreadcrumbSegment } from './file-explorer-types';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../../common/connection-scope';
import { fileEntry, folderEntry } from '../../common/explorer-entry';
import { PlacePermission } from '../../common/access-level';
import { FolderListing } from '../../connectors/connector';
import { archiveSegmentLabel, isArchiveRootSegment } from '../../common/archive/archive-path';
import { diskRootLabel } from '../../connectors/disk/disk-ids';

/** Prefix used for S3 calls is slash-free; this returns the listing prefix with a trailing slash. */
function withSlash(prefix: string): string {
    return prefix ? prefix + '/' : '';
}

/**
 * One folder's listing: the rows inside it, and what the listing said about the folder itself.
 *
 * The zero-byte marker object whose key equals the listed prefix answers for the FOLDER rather
 * than for anything in it — the backend stamps it like every other row — so it is kept out of
 * `rows` and its level is returned beside them. The backend always supplies this row, including
 * at a bucket root, where its key is the empty string.
 */
export function mapListing(prefix: string, objects: S3Object[], sd?: ConnectionScope): FolderListing {
    const base = withSlash(prefix);
    const parentId = toAbsoluteKey(sd, base);
    const rows: ExplorerItem[] = [];
    let folderPermission: PlacePermission | null | undefined;
    let markerSeen = false;
    for (const obj of objects) {
        const key = toRelativeKey(sd, obj.key);
        const relative = key.substring(base.length);
        const name = key.endsWith('/') ? relative.replace(/\/$/, '') : relative;
        if (name === '') {
            // First wins, so a second marker cannot overwrite the answer. A prefixed listing
            // cannot produce two, but reading the listing once must not depend on that.
            if (!markerSeen) {
                markerSeen = true;
                folderPermission = obj.permission;
            }
            continue;
        }
        rows.push(key.endsWith('/')
            ? { ...folderEntry(sd, parentId, name, obj.permission), ...(obj.deleted ? { deleted: true as const } : {}) }
            : fileEntry(sd, parentId, obj));
    }
    return { rows, folderPermission };
}

/** What the view calls its top level: the scope folder when scoped, else the root's name, else its id. */
export function scopeRootLabel(sd: ConnectionScope): string {
    const root = sd?.rootPrefix ?? '';
    return root ? (root.replace(/\/$/, '').split('/').pop() || sd.rootId) : sd.rootName || rootIdLabel(sd);
}

/** A root's id as it is shown: This PC's are words (`home` is Home), the rest are their own names. */
export function rootIdLabel(sd: ConnectionScope): string {
    return sd.connector === 'disk' ? diskRootLabel(sd.rootId) : sd.rootId;
}

/**
 * Both splitters keep empty components: `team//docs` and `team/docs` are different S3
 * prefixes, and bucketPathValidator accepts any prefix character but backslash and
 * null. They differ on what a *trailing* slash means, because the two inputs follow
 * different conventions — collapsing them into one helper silently breaks one of them.
 *
 * rootPrefix may or may not carry its trailing slash, so this branches on it;
 * when present it terminates the path rather than introducing an empty component.
 */
function scopeParts(rootPrefix: string): string[] {
    if (rootPrefix === '') { return []; }
    return (rootPrefix.endsWith('/') ? rootPrefix.slice(0, -1) : rootPrefix).split('/');
}

/**
 * The display path this receives carries no terminator, so every
 * slash separates components and a trailing slash IS a real empty component. This has
 * to round-trip: the empty segment of `a//b` emits `a/`, and re-rendering that must
 * give back `a` plus the empty component. Stripping the slash here would re-render it
 * as plain `a`, quietly moving the user up a level.
 */
function prefixParts(prefix: string): string[] {
    return prefix === '' ? [] : prefix.split('/');
}

/**
 * The full location, spelled out as an s3:// path would be.
 *
 * A scoped connection is pinned to `<bucket>/<rootPrefix>`, and everything above that
 * point is still shown — otherwise the breadcrumb reads as if the bucket were the
 * scope root and the location is ambiguous. Those leading segments are inert: their
 * only job is context, and clicking one would escape the scope. The scope root itself
 * stays navigable, since it is the "go home" jump.
 */
export function buildBreadcrumb(sd: ConnectionScope, prefix: string): BreadcrumbSegment[] {
    const rootParts = scopeParts(sd.rootPrefix ?? '');
    const segments: BreadcrumbSegment[] = [
        // With no fixed path under it the bucket root *is* the scope root, so a
        // bucket-only scope behaves exactly like an unscoped connection.
        { label: rootIdLabel(sd), prefix: '', id: '', navigable: rootParts.length === 0 },
        ...rootParts.map((part, i) => ({
            label: part,
            prefix: '',
            id: `${rootParts.slice(0, i + 1).join('/')}/`,
            navigable: i === rootParts.length - 1,
        })),
    ];

    // Rebuilt from the slice rather than appended to a running string: an empty
    // component has to survive into the prefix a click navigates to.
    const parts = prefixParts(prefix);
    parts.forEach((part, i) => segments.push({
        label: archiveSegmentLabel(part),
        prefix: parts.slice(0, i + 1).join('/'),
        id: toAbsoluteKey(sd, `${parts.slice(0, i + 1).join('/')}/`),
        navigable: true,
        ...(isArchiveRootSegment(part) ? { archive: true as const } : {}),
    }));
    return segments;
}

