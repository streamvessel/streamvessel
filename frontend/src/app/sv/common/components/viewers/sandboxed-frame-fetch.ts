import { NgZone } from '@angular/core';
import { desktopApp } from '../../../../service/target';
import { ViewerHost } from '../../../storage-manager/file-actions/file-viewer/viewer-host';

/** For the viewers drawn in a sandboxed frame (PDF, Office), which has no network of its own. */

/**
 * Desktop serves the page from its own scheme (`electron/main/viewer-protocol.ts`): a sandboxed
 * frame from file:// is refused every file:// script and stylesheet.
 */
export function sandboxedViewerPage(page: string): string {
    // Keep in sync with `VIEWER_ORIGIN` in electron/main/viewer-protocol.ts.
    return desktopApp() ? `sv-viewer://pdf/${page}` : page;
}

/** The file's own fetch failed with a bare TypeError, as a CORS refusal does. */
export class FileReadRefused extends Error {
    constructor(override readonly cause: TypeError) {
        super(cause.message, { cause });
    }
}

export async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
    const response = await fetch(new URL(url, document.baseURI), init);
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    return response;
}

export async function fetchText(path: string): Promise<string> {
    return (await fetchOk(path)).text();
}

/** Without credentials: the link is presigned. A refused read becomes `FileReadRefused`. */
export async function fetchFile(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
    const response = await fetchOk(url, { credentials: 'omit', signal })
        .catch(error => { throw error instanceof TypeError ? new FileReadRefused(error) : error; });
    return response.arrayBuffer();
}

/** A refused read goes to the viewer window, which explains it; anything else to `show`. */
export function reportOpeningFailure(opening: Promise<unknown>, report: {
    signal: AbortSignal; host: ViewerHost | null; zone: NgZone; noun: string; show: (message: string) => void;
}): void {
    opening.catch(error => {
        if (report.signal.aborted) { return; }
        if (error instanceof FileReadRefused && report.host) {
            report.zone.run(() => report.host!.fail(loadError(report.noun, error.cause), { browserRead: true }));
            return;
        }
        report.zone.run(() => report.show(loadError(report.noun, error)));
    });
}

function loadError(noun: string, error: unknown): string {
    const reason = error instanceof Error ? error.message : String(error);
    return `The ${noun} could not be loaded (${reason}).`;
}
