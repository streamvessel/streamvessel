import { promises as fs } from 'fs';
import path from 'path';

/**
 * The PDF, Office, image and media viewer pages (`src/pdf-viewer/`, `src/office-viewer/` and
 * `src/media-viewer/`, copied under `assets/`) run in
 * `<iframe sandbox="allow-scripts">`, an opaque origin. Framed from file:// it loads nothing:
 * Chromium refuses every file:// subresource to an opaque origin ("Not allowed to load local
 * resource"), so its script and styles never arrive and it sits at "Loading…". Served from
 * a scheme of its own it loads them as the extension's sandboxed page does. A frame from here is
 * also a site of its own, so it gets a renderer of its own, without the preload's `electronAPI`:
 * that is why images and media are drawn here on desktop, where a decoder exploit in the page
 * would otherwise hold the bridge.
 *
 * The scheme serves those pages' files and nothing else: not the bundle, not the preload, not
 * pdf.js or the Office parsers (the renderer reads those from file:// and posts them in). The renderer's own CSP admits
 * this origin in frame-src and no other directive; `configureSession` (window.ts) leaves its
 * policy off these responses and no others.
 */
export const VIEWER_SCHEME = 'sv-viewer';
export const VIEWER_ORIGIN = `${VIEWER_SCHEME}://pdf`;

const SERVED: Readonly<Record<string, string>> = {
    '/assets/pdf-viewer/viewer.html': 'text/html; charset=utf-8',
    '/assets/pdf-viewer/viewer.js': 'text/javascript; charset=utf-8',
    '/assets/pdf-viewer/viewer.css': 'text/css; charset=utf-8',
    '/assets/pdfjs/web/pdf_viewer.css': 'text/css; charset=utf-8',
    '/assets/office-viewer/viewer.html': 'text/html; charset=utf-8',
    '/assets/office-viewer/viewer.js': 'text/javascript; charset=utf-8',
    '/assets/office-viewer/viewer.css': 'text/css; charset=utf-8',
    '/assets/media-viewer/image.html': 'text/html; charset=utf-8',
    '/assets/media-viewer/media.html': 'text/html; charset=utf-8',
    '/assets/media-viewer/frame.js': 'text/javascript; charset=utf-8',
    '/assets/media-viewer/frame.css': 'text/css; charset=utf-8',
    // The AVI/WMV player: its page, its script, and avbridge bundled for it at build time
    // (scripts/bundle-frame-player.mjs).
    '/assets/media-viewer/legacy.html': 'text/html; charset=utf-8',
    '/assets/media-viewer/legacy.js': 'text/javascript; charset=utf-8',
    '/assets/media-viewer/avbridge-player.js': 'text/javascript; charset=utf-8',
};

/**
 * libav.js's files for the AVI/WMV player, named by its version, so matched by name in this one
 * folder: the loader, its worker script (and the classic copy scripts/bundle-frame-player.mjs
 * makes of it) and its wasm. The frame imports and fetches them, which
 * from an opaque origin are CORS requests: these answer with `Access-Control-Allow-Origin: *`,
 * and nothing else here does.
 */
const LIBAV_FOLDER = '/assets/libav/avbridge/';
const LIBAV_FILE = /^libav-[\w.-]+\.(mjs|js|wasm)$/;
const LIBAV_TYPES: Readonly<Record<string, string>> = {
    mjs: 'text/javascript; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    wasm: 'application/wasm',
};

function libavType(pathname: string): string | null {
    if (!pathname.startsWith(LIBAV_FOLDER)) return null;
    const match = LIBAV_FILE.exec(pathname.slice(LIBAV_FOLDER.length));
    return match ? LIBAV_TYPES[match[1]] : null;
}

/**
 * The page states its own policy in a `<meta>` (for the PDF and Office pages the extension
 * manifest's `sandbox` entry repeats it; viewer-protocol.test.ts holds the two together). This adds the one directive a `<meta>`
 * cannot carry, so the page is sandboxed even if something loads it unframed.
 */
export const VIEWER_CSP = 'sandbox allow-scripts';

/** The served path a request names, or null for anything outside the served files. */
export function viewerFile(url: string): string | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (`${parsed.protocol}//${parsed.host}` !== VIEWER_ORIGIN) return null;
    return Object.hasOwn(SERVED, parsed.pathname) || libavType(parsed.pathname) ? parsed.pathname : null;
}

/** A scheme and the privileges Electron grants it. */
export interface PrivilegedScheme {
    scheme: string;
    privileges: { standard: boolean; secure: boolean; supportFetchAPI: boolean; corsEnabled: boolean; stream?: boolean };
}

/** Electron's `protocol`, as much of it as this uses. */
export interface ProtocolLike {
    registerSchemesAsPrivileged(schemes: PrivilegedScheme[]): void;
    handle(scheme: string, handler: (request: Request) => Promise<Response>): void;
}

/**
 * Before `app.ready`: a standard, secure scheme, so the page's 'self' and relative links resolve.
 * `supportFetchAPI` and `corsEnabled` let the AVI/WMV frame import and fetch libav's files, which
 * alone answer CORS (`libavType`).
 *
 * Electron keeps only the last `registerSchemesAsPrivileged` call, so this is the app's one, and
 * `also` adds the others to it: `svfile:` while the disk switch is on (disk/svfile-protocol.ts).
 */
export function registerViewerScheme(protocol: ProtocolLike, also: readonly PrivilegedScheme[] = []): void {
    protocol.registerSchemesAsPrivileged([
        { scheme: VIEWER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
        ...also,
    ]);
}

/** `rendererRoot` is the folder the renderer is loaded from (`dist/electron`). */
export function handleViewerScheme(protocol: ProtocolLike, rendererRoot: string): void {
    protocol.handle(VIEWER_SCHEME, request => viewerResponse(rendererRoot, request.url));
}

export async function viewerResponse(rendererRoot: string, url: string): Promise<Response> {
    const file = viewerFile(url);
    if (!file) return new Response(null, { status: 404 });
    try {
        // Security: `viewerFile` answers only a name from the fixed SERVED list, or a libav file name
        // (letters, digits, dots and dashes) in its one folder.
        const body = await fs.readFile(path.join(rendererRoot, ...file.split('/'))); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        const libav = libavType(file);
        return new Response(body, {
            headers: libav
                ? { 'Content-Type': libav, 'Content-Security-Policy': VIEWER_CSP, 'Access-Control-Allow-Origin': '*' }
                : { 'Content-Type': SERVED[file], 'Content-Security-Policy': VIEWER_CSP },
        });
    } catch {
        return new Response(null, { status: 404 });
    }
}
