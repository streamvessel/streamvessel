import { ArchiveKind } from './archive-path';
import { parentOf } from '../explorer-item';

/** Where one zip entry's bytes are, and how they are stored. */
export interface ZipLocation {
    method: number;
    flags: number;
    compressedSize: number;
    localHeaderOffset: number;
}

/** One file or explicit folder in an archive. Paths are normalized: slash-separated, no
 *  leading slash, no empty or `.` segments, and a folder's ends in a slash. */
export interface ArchiveEntry {
    path: string;
    isFolder: boolean;
    /** Uncompressed. Undefined when it cannot be known without reading the whole file: a `.gz`
     *  the browser has already decoded. */
    size: number | undefined;
    lastModified?: string;
    zip?: ZipLocation;
    /** Offset of the entry's data in the uncompressed tar stream. */
    tarOffset?: number;
}

/** One folder's direct children. */
export interface ArchiveFolder {
    /** Child folder name to the folder's own entry, when the archive held one. */
    folders: Map<string, ArchiveEntry | undefined>;
    files: ArchiveEntry[];
}

export interface ArchiveIndex {
    kind: ArchiveKind;
    /** Keyed by folder path: '' for the root, otherwise trailing-slashed. */
    folders: Map<string, ArchiveFolder>;
    /** Files only, keyed by path. */
    files: Map<string, ArchiveEntry>;
    /** The archive's ETag when it was indexed, where the storage gave one. */
    revision?: string;
}

/** Thrown for anything about an archive's contents the app cannot read. The message is the
 *  user-facing explanation. */
export class ArchiveError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'ArchiveError';
    }
}

/**
 * Slash-separated, no leading slash, no empty or `.` segments. Backslashes count as separators,
 * because archivers on Windows have written them. `..` is kept as a literal name: nothing here
 * resolves paths against a file system, so it cannot climb out of anything.
 */
export function normalizeEntryPath(raw: string): { path: string; isFolder: boolean } {
    const unified = raw.replace(/\\/g, '/');
    const isFolder = unified.endsWith('/');
    const segments = unified.split('/').filter(s => s !== '' && s !== '.');
    const joined = segments.join('/');
    return { path: isFolder && joined ? joined + '/' : joined, isFolder };
}

function ownName(path: string): string {
    const trimmed = path.replace(/\/$/, '');
    return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/**
 * Builds the folder tree. Archives routinely omit folder entries and list only files, so every
 * folder a path passes through is created whether or not the archive named it. A later entry
 * for the same path replaces an earlier one, which is what extracting the archive would do.
 */
export function buildArchiveIndex(kind: ArchiveKind, entries: readonly ArchiveEntry[]): ArchiveIndex {
    const folders = new Map<string, ArchiveFolder>([['', { folders: new Map(), files: [] }]]);
    const files = new Map<string, ArchiveEntry>();

    const ensureFolder = (path: string): ArchiveFolder => {
        let folder = folders.get(path);
        if (!folder) {
            folder = { folders: new Map(), files: [] };
            folders.set(path, folder);
            const parent = ensureFolder(parentOf(path));
            if (!parent.folders.has(ownName(path))) {
                parent.folders.set(ownName(path), undefined);
            }
        }
        return folder;
    };

    for (const entry of entries) {
        if (entry.path === '') { continue; }
        if (entry.isFolder) {
            ensureFolder(entry.path);
            ensureFolder(parentOf(entry.path)).folders.set(ownName(entry.path), entry);
        } else {
            files.set(entry.path, entry);
        }
    }
    // Every folder first, so a clash is found whichever order the archive lists the two in.
    for (const entry of files.values()) {
        ensureFolder(parentOf(entry.path));
    }
    for (const entry of [...files.values()]) {
        // A file and a folder of one name: the folder wins, as it would on disk once one of them
        // had been extracted over the other, and the file is gone from every view of the archive.
        if (folders.has(entry.path + '/')) {
            files.delete(entry.path);
            continue;
        }
        ensureFolder(parentOf(entry.path)).files.push(entry);
    }
    return { kind, folders, files };
}
