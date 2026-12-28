// URL predicates for the main process's navigation and external-open guards.
// Kept out of window.ts so they can be unit-tested without importing `electron`.

const EXTERNAL_OPEN_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/**
 * A local `file:` URL's path, decoded, in a form two paths can be compared in: `/C:/app/x` on
 * Windows (lowercased, since Windows names one folder however it is typed, and Chromium uppercases
 * the drive letter), `/opt/app/x` elsewhere. Null for anything else.
 *
 * Refused, with null: a host (on Windows `file://attacker.example/share/x.html` is a UNC path that
 * pulls remote SMB content into a webContents that still has the preload attached), a path that
 * starts with `//` (`file:////host/share`, the same UNC path with its host moved into the path),
 * a `.` or `..` segment once decoded (`..%2F` is not resolved by the URL parser), and an encoding
 * that does not decode.
 */
function localFilePath(url: string, windows: boolean): string | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'file:' || parsed.host !== '') return null;
    let decoded: string;
    try {
        decoded = decodeURIComponent(parsed.pathname);
    } catch {
        return null;
    }
    decoded = forPlatform(decoded, windows);
    if (decoded.startsWith('//')) return null;
    if (decoded.split('/').some(segment => segment === '.' || segment === '..')) return null;
    return decoded;
}

/** Windows reads `\\` as `/` and names one folder however it is cased; elsewhere a path is as written. */
function forPlatform(p: string, windows: boolean): string {
    return windows ? p.replace(/\\/g, '/').toLowerCase() : p;
}

/** A path on this platform in `localFilePath`'s form, without a trailing slash. */
function comparablePath(fsPath: string, windows: boolean): string {
    return (windows ? `/${forPlatform(fsPath, true)}` : fsPath).replace(/\/+$/, '');
}

/**
 * True only for the bundled renderer's own URLs: a `file:` URL inside `rendererRoot`, the folder
 * the window loads `index.html` from.
 *
 * `startsWith('file://')` is NOT sufficient, and neither is an empty host alone: any file on the
 * disk is a `file:` URL with no host, a dropped `.html` or a downloaded page among them, and any of
 * them loaded in this window would keep the preload and so `window.electronAPI`.
 */
export function isLocalRendererUrl(url: string, rendererRoot: string, platform: string): boolean {
    const windows = platform === 'win32';
    const local = localFilePath(url, windows);
    return local !== null && local.startsWith(`${comparablePath(rendererRoot, windows)}/`);
}

/**
 * True only for the bundle's `index.html` itself, whatever its route: the hash, where Angular's
 * routes live, and a query are ignored. The one page the main process answers IPC from.
 */
export function isRendererIndexUrl(url: string, indexHtml: string, platform: string): boolean {
    const windows = platform === 'win32';
    const local = localFilePath(url, windows);
    return local !== null && local === comparablePath(indexHtml, windows);
}

/**
 * Whether a frame in the page (never the main frame, which `isLocalRendererUrl` keeps to the bundle)
 * may load `url`. Only a `file:` URL is this check's: one outside the bundle is a page from the disk
 * shown beside the app, so it is refused, as is a URL that does not parse. Every other scheme is left
 * to the renderer's CSP (`frame-src`), which already admits only the bundle and the viewers' own
 * `sv-viewer:` pages; `'self'` on a `file:` page matches every `file:` URL, which is why this exists.
 */
export function frameMayLoad(url: string, rendererRoot: string, platform: string): boolean {
    let protocol: string;
    try {
        protocol = new URL(url).protocol;
    } catch {
        return false;
    }
    return protocol !== 'file:' || isLocalRendererUrl(url, rendererRoot, platform);
}

/** True for URLs we are willing to hand to the user's default browser. */
export function isExternallyOpenable(url: string): boolean {
    try {
        return EXTERNAL_OPEN_SCHEMES.has(new URL(url).protocol);
    } catch {
        return false;
    }
}
