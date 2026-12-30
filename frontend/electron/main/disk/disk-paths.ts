import path from 'path';

/**
 * The folders This PC lists beside Home, as Electron's `app.getPath` names them (which follows
 * OneDrive's redirection on Windows).
 */
export const KNOWN_FOLDERS = ['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'] as const;

/** A root that is a folder Electron names, and where it is now. */
export interface Place {
    id: string;
    path: string;
}

/** Home and the known folders, as `getPath` reports them; one it cannot name is left out. */
export function placesOf(getPath: (name: string) => string): Place[] {
    const places: Place[] = [];
    for (const id of ['home', ...KNOWN_FOLDERS]) {
        try {
            const where = getPath(id);
            if (where) places.push({ id, path: where });
        } catch {
            // Electron throws for a folder this system does not have.
        }
    }
    return places;
}

const DRIVE_ROOT = /^drive-([a-z])$/;

/** The id of a drive's root: lowercase and never a path, since it is a URL's host and a saved id. */
export function driveRootId(letter: string): string {
    return `drive-${letter.toLowerCase()}`;
}

/** Whether a root id names a drive (`drive-c`), which only Windows has. */
export function isDriveRootId(rootId: unknown): rootId is string {
    return typeof rootId === 'string' && DRIVE_ROOT.test(rootId);
}

/** Where a root is, or undefined for an id that names none. A drive is one only on Windows. */
export function rootPath(rootId: string, places: readonly Place[], platform: string): string | undefined {
    if (typeof rootId !== 'string') return undefined;
    const drive = DRIVE_ROOT.exec(rootId);
    if (drive) return platform === 'win32' ? `${drive[1].toUpperCase()}:\\` : undefined;
    return places.find(place => place.id === rootId)?.path;
}

/** `.`, `..`, and either written with `%2e`. */
const DOTS = /^(\.|%2e){1,2}$/i;

/**
 * Whether `relPath` is an id the page may name: forward-slash segments under the root, a folder
 * written with its trailing slash, `''` the root itself. A leading separator, `\`, `:` (a drive
 * letter, an alternate data stream), NUL, an empty segment and a `.` or `..` are refused, so one
 * file has one id and no id climbs out of its root. The renderer applies the same rule
 * (`disk-ids.ts`); this is the one that holds.
 */
export function isCanonicalRelPath(relPath: unknown): relPath is string {
    if (typeof relPath !== 'string') return false;
    if (relPath === '') return true;
    if (relPath.length > 32_000 || /[\\:\0]/.test(relPath) || relPath.startsWith('/')) return false;
    const segments = (relPath.endsWith('/') ? relPath.slice(0, -1) : relPath).split('/');
    return segments.every(segment => segment !== '' && !DOTS.test(segment));
}

/** The absolute path of a canonical id under `base`. */
export function resolveIn(base: string, relPath: string, platform: string): string {
    const join = platform === 'win32' ? path.win32.join : path.posix.join;
    const segments = relPath.split('/').filter(Boolean);
    // Security: every segment passed isCanonicalRelPath, so none is `..` and none is absolute.
    return segments.length ? join(base, ...segments) : base; // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
}

/**
 * Whether `outer` is `inner` or one of its ancestors, as the file system compares names: without
 * case on Windows and macOS. Both are absolute paths `resolveIn` made, so neither holds `..`.
 */
/** Whether names on `platform`'s own disks ignore case: Windows' and macOS' do, Linux's do not. */
export function foldsCase(platform: string): boolean {
    return platform === 'win32' || platform === 'darwin';
}

export function pathHolds(outer: string, inner: string, platform: string): boolean {
    const p = platform === 'win32' ? path.win32 : path.posix;
    const fold = (value: string) => {
        const plain = p.normalize(value);
        const trimmed = plain.length > p.parse(plain).root.length ? plain.replace(/[\\/]+$/, '') : plain;
        return foldsCase(platform) ? trimmed.toLowerCase() : trimmed;
    };
    const a = fold(outer);
    const b = fold(inner);
    if (a === b) return true;
    return b.startsWith(a.endsWith(p.sep) ? a : a + p.sep);
}

/** The file or folder an id names, or undefined for an id that is not canonical or a root there is none of. */
export function locate(rootId: string, relPath: unknown, places: readonly Place[], platform: string): string | undefined {
    const base = rootPath(rootId, places, platform);
    if (base === undefined || !isCanonicalRelPath(relPath)) return undefined;
    return resolveIn(base, relPath, platform);
}
