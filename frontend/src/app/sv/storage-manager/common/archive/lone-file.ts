import { ExplorerItem } from '../explorer-item';
import { getFileExtension, getFileNameFromPath } from '../key-path';
import { archiveEntryId, archiveKindOf, ArchivePath, isArchivePath, isLoneFileKind, loneFileName, splitArchivePath } from './archive-path';

/**
 * The one rule for a lone `.gz` or `.zst`, the S3 connector's and `withLoneFileViews`'s alike: which
 * file is one, which id names the file it holds, and what viewing it opens.
 */

/** A .gz or .zst that is a file in its own right: not a .tar.gz or .tar.zst, and not inside another archive. */
export function isLoneFile(item: ExplorerItem): boolean {
    return !item.isFolder && !isArchivePath(item.id) && isLoneFileKind(archiveKindOf(item.name));
}

/** What a lone .gz or .zst views as: the file it holds, decompressed (`Connector.viewAs`). */
export function loneFileView(item: ExplorerItem): { id: string; extension: string } | undefined {
    if (!isLoneFile(item)) { return undefined; }
    const inner = loneFileName(item.name);
    return { id: archiveEntryId(item.id, inner), extension: getFileExtension(inner) };
}

/** Whether a path into a lone .gz or .zst names the one file it holds, under the name it is given. */
export function isLoneFileEntry(path: ArchivePath): boolean {
    return isLoneFileKind(archiveKindOf(path.archiveKey)) && path.entryPath === loneFileName(getFileNameFromPath(path.archiveKey));
}

/** The id of the file inside a lone .gz or .zst, split; undefined for any other id. */
export function loneFileInside(id: string): ArchivePath | undefined {
    const path = splitArchivePath(id);
    return path && isLoneFileEntry(path) ? path : undefined;
}
