import { Observable, throwError } from 'rxjs';
import { ItemCapabilities } from '../capabilities';
import { ExplorerItem } from '../../common/explorer-item';
import { ARCHIVE_READ_ONLY, ArchiveKind, archiveKindOf, isArchivePath } from '../../common/archive/archive-path';
import { ArchiveError } from '../../common/archive/archive-index';

/**
 * What an archive's contents may do: be looked at and saved elsewhere, nothing more. The S3 and disk
 * connectors both browse archives (`docs/design-notes/archives.md`) and answer this for every entry.
 */
export const ARCHIVE_ENTRY_CAPABILITIES: ItemCapabilities = Object.freeze({
    editText: false, rename: false, copy: false, move: false, trash: false, delete: false, properties: false,
    // Its versions are the archive's, and nothing in it was deleted on its own.
    history: false, restore: false,
    // Nothing inside an archive has a key of its own to presign or grant.
    share: false,
    // Nothing can be put into one either: the archive is a file, and these are views of it.
    write: false,
});

/** The archive format of a file in its own right, or undefined. One inside another archive is not
 *  browsable: its bytes are not addressable by range. */
export function fileArchiveKind(item: ExplorerItem): ArchiveKind | undefined {
    return !item.isFolder && !isArchivePath(item.id) ? archiveKindOf(item.name) : undefined;
}

export function readOnlyArchive(message = ARCHIVE_READ_ONLY): Observable<never> {
    return throwError(() => new ArchiveError(message));
}
