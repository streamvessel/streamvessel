import { S3Object } from '../../service/dto/s3-object';
import { ArchivePath, archiveEntryId } from '../../common/archive/archive-path';
import { ArchiveEntry, ArchiveError, ArchiveIndex } from '../../common/archive/archive-index';

/**
 * An archive's index read back as listing rows, the shape every connector's listing already
 * takes. Nothing here knows which storage holds the archive; `rootId` is only stamped on rows.
 */

/** Stamped on every row inside an archive, so each write gate already reads it as browse-only. */
const ARCHIVE_PERMISSION = 'READ' as const;

function row(rootId: string, archiveKey: string, path: string, size: number, lastModified?: string): S3Object {
    return { bucket: rootId, key: archiveEntryId(archiveKey, path), size, lastModified, permission: ARCHIVE_PERMISSION };
}

/** One folder level — the folder's own marker row first, so `mapListing` builds its rows exactly
 *  as it does for a real prefix. */
export function archiveListing(rootId: string, path: ArchivePath, index: ArchiveIndex,
                               foldersOnly?: boolean): S3Object[] {
    const folder = index.folders.get(path.entryPath);
    if (!folder) {
        throw new ArchiveError('This folder is not in the archive.');
    }
    return [
        row(rootId, path.archiveKey, path.entryPath, 0),
        ...[...folder.folders].map(([name, entry]) =>
            row(rootId, path.archiveKey, `${path.entryPath}${name}/`, 0, entry?.lastModified)),
        ...(foldersOnly ? [] : folder.files.map(entry =>
            row(rootId, path.archiveKey, entry.path, entry.size, entry.lastModified))),
    ];
}

/** Every file at or below the folder, as a recursive listing returns them. */
export function archiveFilesUnder(rootId: string, path: ArchivePath, index: ArchiveIndex): S3Object[] {
    return [...index.files.values()]
        .filter(entry => entry.path.startsWith(path.entryPath))
        .map(entry => row(rootId, path.archiveKey, entry.path, entry.size, entry.lastModified));
}

export function archiveFile(index: ArchiveIndex, path: ArchivePath): ArchiveEntry {
    const entry = index.files.get(path.entryPath);
    if (!entry) {
        throw new ArchiveError('This file is not in the archive any more.');
    }
    return entry;
}

/** The row `archiveListing` would give the entry at `entryPath` (a file, or a folder written with
 *  or without its slash), or undefined when the archive holds neither. Written with its slash, it
 *  names the folder alone, as `Connector.item` asks. */
export function archiveItem(rootId: string, path: ArchivePath, index: ArchiveIndex): S3Object | undefined {
    const bare = path.entryPath.replace(/\/$/, '');
    if (!bare) { return undefined; }
    const file = path.entryPath.endsWith('/') ? undefined : index.files.get(bare);
    if (file) {
        return row(rootId, path.archiveKey, file.path, file.size, file.lastModified);
    }
    if (index.folders.has(bare + '/')) {
        const cut = bare.lastIndexOf('/') + 1;
        const lastModified = index.folders.get(bare.slice(0, cut))?.folders.get(bare.slice(cut))?.lastModified;
        return row(rootId, path.archiveKey, bare + '/', 0, lastModified);
    }
    return undefined;
}
