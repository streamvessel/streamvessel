/**
 * Where an archive's contents live in the id space of the storage that holds it.
 *
 * An entry's id is the archive's own key, the separator, and the entry's path inside it:
 * `photos/2024.zip!/raw/IMG_0001.jpg`, and the archive's root folder is `photos/2024.zip!/`.
 * Ids stay slash-delimited all the way down, so everything that derives hierarchy from a key —
 * `parentOf`, the breadcrumb, `ancestors` — works on them unchanged. The `!/` is the separator
 * jar: URLs use, and a real key containing it is read as a path into an archive only when the
 * part before it names one (see `archiveKindOf`).
 */
export const ARCHIVE_SEPARATOR = '!/';

/** Why nothing inside an archive can be changed: the connector's refusal and the cues' tooltip. */
export const ARCHIVE_READ_ONLY = 'Files inside an archive can\'t be changed. Download the archive to edit it.';

export type ArchiveKind = 'zip' | 'tar' | 'tgz' | 'tzst' | 'gz' | 'zst';

/** Whether a kind holds one file, named after the archive, rather than a tree: a lone `.gz` or `.zst`. */
export function isLoneFileKind(kind: ArchiveKind | undefined): boolean {
    return kind === 'gz' || kind === 'zst';
}

/**
 * The name of the file a lone `.gz` or `.zst` holds: the archive's own name without that suffix,
 * as `gunzip` and `unzstd` name what they write. A name a gzip header may store is ignored.
 */
export function loneFileName(archiveName: string): string {
    return archiveName.replace(/\.(gz|zst)$/i, '') || 'file';
}

// Zip in all but name. Office documents and EPUBs are zips too, but a double-click on one means
// "open the document", not "show me its XML".
const ZIP_EXTENSIONS = ['zip', 'jar', 'war', 'ear', 'aar', 'apk', 'whl', 'nupkg', 'vsix', 'xpi'];

/** The format a file name says it holds, or undefined for anything that is not browsable. */
export function archiveKindOf(name: string): ArchiveKind | undefined {
    const lower = name.toLowerCase();
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) { return 'tgz'; }
    if (lower.endsWith('.tar.zst') || lower.endsWith('.tzst')) { return 'tzst'; }
    if (lower.endsWith('.tar')) { return 'tar'; }
    // A lone compressed file, holding the one file it decompresses to.
    if (lower.endsWith('.gz') && lower.length > 3) { return 'gz'; }
    if (lower.endsWith('.zst') && lower.length > 4) { return 'zst'; }
    const dot = lower.lastIndexOf('.');
    return dot >= 0 && ZIP_EXTENSIONS.includes(lower.slice(dot + 1)) ? 'zip' : undefined;
}

/** An id inside an archive, split into the archive's key and the entry's path within it. */
export interface ArchivePath {
    archiveKey: string;
    /** '' for the archive root; trailing-slashed for a folder. */
    entryPath: string;
}

/**
 * Splits an id at its FIRST separator whose left side names an archive. Nested archives are
 * not browsable, so a second separator is part of the entry path.
 */
export function splitArchivePath(id: string): ArchivePath | undefined {
    if (!id) { return undefined; }
    let from = 0;
    for (;;) {
        const at = id.indexOf(ARCHIVE_SEPARATOR, from);
        if (at < 0) { return undefined; }
        const archiveKey = id.slice(0, at);
        if (archiveKindOf(archiveKey)) {
            return { archiveKey, entryPath: id.slice(at + ARCHIVE_SEPARATOR.length) };
        }
        from = at + 1;
    }
}

export function isArchivePath(id: string): boolean {
    return splitArchivePath(id) !== undefined;
}

/** Whether `id` is an archive's root folder (`a.zip!/`), rather than a folder inside it. */
export function isArchiveRootId(id: string): boolean {
    return splitArchivePath(id)?.entryPath === '';
}

/** The folder id that shows an archive's contents. */
export function archiveRootId(archiveKey: string): string {
    return archiveEntryId(archiveKey, '');
}

export function archiveEntryId(archiveKey: string, entryPath: string): string {
    return archiveKey + ARCHIVE_SEPARATOR + entryPath;
}

/**
 * A path segment as a breadcrumb should show it: an archive's root segment carries the `!`
 * of its separator, which is id syntax, not part of the name.
 */
export function archiveSegmentLabel(segment: string): string {
    return isArchiveRootSegment(segment) ? segment.slice(0, -1) : segment;
}

/** Whether a breadcrumb segment is an archive's root, which carries its separator's `!`. */
export function isArchiveRootSegment(segment: string): boolean {
    return segment.endsWith('!') && archiveKindOf(segment.slice(0, -1)) !== undefined;
}

/** The archive's own file name for an id inside it (`a.zip` for `logs/a.zip!/x.txt`), or undefined. */
export function archiveNameOf(id: string): string | undefined {
    const archiveKey = splitArchivePath(id)?.archiveKey;
    return archiveKey === undefined ? undefined : archiveKey.slice(archiveKey.lastIndexOf('/') + 1);
}

/**
 * A path as a person should read it: the `!/` that steps into an archive is id syntax, so it
 * shows as ` › ` (`logs/a.zip › inner/path`). A path outside an archive comes back unchanged;
 * the archive's root shows as the archive itself.
 */
export function archiveDisplayPath(path: string): string {
    const inArchive = splitArchivePath(path);
    if (!inArchive) { return path; }
    return inArchive.entryPath ? `${inArchive.archiveKey} › ${inArchive.entryPath}` : inArchive.archiveKey;
}

/**
 * A folder as a message names it: `a.zip › css` for a folder inside an archive, the plain path
 * otherwise, and never a trailing slash. Takes the folder WITH its slash: the archive root `a.zip!/`
 * stripped first would read `a.zip!`, which no longer splits.
 */
export function folderDisplayName(path: string): string {
    return archiveDisplayPath(path).replace(/\/$/, '');
}
