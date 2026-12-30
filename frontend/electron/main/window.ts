import { BrowserWindow, session, app, shell, dialog } from 'electron';
import path from 'path';
import { frameMayLoad, isExternallyOpenable, isLocalRendererUrl } from './url-guard';
import { rendererRecovery } from './renderer-recovery';
import { VIEWER_ORIGIN } from './viewer-protocol';
import { refuseFramePermissions } from './frame-permissions';
import { mainWindowPreferences, RuntimeFacts } from './web-preferences';

// connect-src / img-src / font-src / media-src are deliberately absent, and
// there is no default-src to stand in for them: the renderer must reach
// arbitrary S3 / STS endpoints whose regions and presigned-link hosts aren't
// knowable at build time. Tightening those needs a runtime allowlist; deferred
// past v0.1.0. What IS pinned below governs navigation and markup injection
// rather than network reach — the paths that would otherwise hand the preload
// bridge to remote content.
const CONTENT_SECURITY_POLICY = [
    // 'wasm-unsafe-eval' compiles WebAssembly and nothing else: string eval stays refused.
    // libav.js (avbridge, the AVI/WMV player) cannot start without it; the extension's policy has it too.
    "script-src 'self' 'wasm-unsafe-eval'",
    "object-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "base-uri 'self'",              // no <base> rewriting relative URLs
    "form-action 'self'",           // no form POSTing the window to a remote origin
    `frame-src 'self' ${VIEWER_ORIGIN}`, // the PDF viewer page, from viewer-protocol.ts
].join('; ');

// A response header, and still in force for the file:// renderer: Electron runs
// onHeadersReceived for file:// loads too. electron-csp.spec.ts holds it to that.
//
// Configures the DEFAULT session, which is app-global — this must run once,
// not per window. `onHeadersReceived` keeps only its most recent listener, so
// calling it from createMainWindow() (which runs again on `activate`) worked
// by accident rather than by design.
export function configureSession(): void {
    refuseFramePermissions(session.defaultSession);
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        // The PDF viewer page (viewer-protocol.ts) keeps its own, stricter policy: the renderer's
        // would add `script-src 'self'` to it and refuse the page's blob: modules. Every other
        // response keeps the renderer's, so a document no one foresaw is never left with none.
        if (details.url.startsWith(`${VIEWER_ORIGIN}/`)) {
            callback({});
            return;
        }
        callback({
            responseHeaders: {
                ...details.responseHeaders,
                'Content-Security-Policy': [CONTENT_SECURITY_POLICY],
            },
        });
    });
}


/** The folder the renderer is loaded from. */
export function rendererRoot(): string {
    return path.join(app.getAppPath(), 'dist', 'electron');
}

/** The page the window loads, and the only one the main process answers IPC from (ipc/caller.ts). */
export function rendererIndex(): string {
    return path.join(rendererRoot(), 'index.html');
}

export function openExternally(url: string): void {
    shell.openExternal(url).catch(err =>
        console.warn('[window] failed to open externally', url, err));
}

export function createMainWindow(facts: RuntimeFacts): BrowserWindow {
    const win = new BrowserWindow({
        width: 1280,
        height: 800,
        webPreferences: mainWindowPreferences(path.join(__dirname, '..', 'preload', 'preload.js'), facts),
    });

    // Nothing may navigate this window off the bundled renderer, and the renderer is the bundle's
    // own folder, not any file on the disk (url-guard.ts). Without this,
    // a single `location.href = 'https://…'` — from injected markup, a
    // target=_self link, or a redirect — would load remote content into a
    // webContents that still has the preload attached, handing that origin
    // window.electronAPI (i.e. every stored S3 credential). Angular's hash
    // routing raises did-navigate-in-page, not will-navigate, so in-app
    // navigation is unaffected.
    win.webContents.on('will-navigate', (event) => {
        const { url } = event;
        if (isLocalRendererUrl(url, rendererRoot(), process.platform)) return;
        event.preventDefault();
        // Degrade to "opens in the browser" rather than "nothing happens".
        // externalRedirectGuard uses location.replace() for the retired
        // /tos|/privacy|/faq|/contact-us routes, and a bare preventDefault
        // leaves the user staring at an unchanged window with only a
        // main-process warning to show for it.
        if (isExternallyOpenable(url)) {
            openExternally(url);
            return;
        }
        console.warn(`[window] blocked in-window navigation to ${url}`);
    });

    // A frame in the page is held to the bundle as well: it has no preload, and the caller
    // check refuses its IPC, but it must not show a page from the disk beside the app. Electron
    // raises this for every frame; the main frame is will-navigate's, above.
    win.webContents.on('will-frame-navigate', (event) => {
        if (event.isMainFrame || frameMayLoad(event.url, rendererRoot(), process.platform)) return;
        event.preventDefault();
        console.warn(`[window] blocked a frame's navigation to ${event.url}`);
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
        if (isExternallyOpenable(url)) {
            openExternally(url);
        }
        return { action: 'deny' };
    });

    const indexHtml = rendererIndex();
    // Uncaught: the unhandled rejection is written to main.log (logging.ts), which
    // is where a renderer that failed to load can be diagnosed.
    void win.loadFile(indexHtml);

    const recover = rendererRecovery({
        // The window may close while a crash is handled; there is then nothing to recover.
        reload: () => {
            if (!win.isDestroyed()) void win.loadFile(indexHtml);
        },
        offerReload: async reason => !win.isDestroyed() && (await dialog.showMessageBox(win, {
            type: 'error',
            title: app.name,
            message: 'The window keeps crashing',
            detail: `It has crashed several times in the last minute (${reason}). Reload it once more, or quit?`,
            buttons: ['Reload', 'Quit'],
            defaultId: 0,
            cancelId: 1,
        })).response === 0,
        quit: () => app.quit(),
        log: message => console.error(message),
    });
    win.webContents.on('render-process-gone', (_event, details) => recover(details));

    return win;
}
