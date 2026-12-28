import type { NgZone } from '@angular/core';
import { from, Observable, of } from 'rxjs';

/** Releases a URL this tab minted with URL.createObjectURL. Any other URL, such as web mode's https
 *  presigned links, is not ours to revoke and is left alone. */
export function revokeIfObjectUrl(url?: string): void {
    if (url?.startsWith('blob:')) {
        URL.revokeObjectURL(url);
    }
}

/**
 * The opened tab owns the URL, so revoking when the opener finishes would blank the file
 * being read. A blocked popup (null window) never opened it at all.
 */
export function revokeWhenWindowCloses(openedWindow: Window | null, url: string,
                                       pollMs = 2000, zone?: NgZone): void {
    if (!url?.startsWith('blob:')) {
        return;
    }
    if (!openedWindow) {
        revokeIfObjectUrl(url);
        return;
    }
    // Outside Angular: in-zone this ticks change detection and blocks isStable forever.
    const schedule = () => {
        const timer = setInterval(() => {
            if (openedWindow.closed) {
                clearInterval(timer);
                URL.revokeObjectURL(url);
            }
        }, pollMs);
    };
    zone ? zone.runOutsideAngular(schedule) : schedule();
}

/**
 * A URL for an `<img>` to draw a blob from. An SVG gets a data: URL: it runs nothing inside an
 * `<img>`, but the browser's own "Open image in new tab" would run its scripts on the app's origin
 * from an object URL, and a data: page has no origin.
 */
export function imageUrl(blob: Blob): Observable<string> {
    return blob.type.startsWith('image/svg') ? from(dataUrl(blob)) : of(URL.createObjectURL(blob));
}

function dataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}
