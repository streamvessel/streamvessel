import { NavigationEnd, Router } from '@angular/router';
import { ToastMessageOptions, MessageService } from 'primeng/api';
import { filter, map, Observable } from 'rxjs';

/** A toast this young is the one the navigation was for ("Saved!" and then the move away). */
export const TOAST_GRACE_MS = 1500;
/** A toast asked to stay this long is a standing warning, such as a failed CORS setup. */
export const KEEP_LIFE_MS = 60_000;

/** How `<p-toast [preventOpenDuplicates]>` tells two messages apart. */
function same(a: ToastMessageOptions, b: ToastMessageOptions): boolean {
    return a.severity === b.severity && a.summary === b.summary && a.detail === b.detail;
}

/** A router URL without its query or fragment. */
export function pathOf(url: string): string {
    return url.split(/[?#]/)[0];
}

export interface StaleToasts {
    /** Tell it a toast was closed, so a standing warning the user dismissed stops holding the rest. */
    closed(message: ToastMessageOptions | undefined): void;
    unsubscribe(): void;
}

/**
 * Clears the toasts on screen when the user moves to another page, because a toast that
 * outlives its page talks about something no longer in view.
 *
 * The path decides, not the URL: the explorer's folder moves only change the query, and a
 * failure there should not disappear with the click that might fix it. The first navigation
 * clears nothing, so a toast raised while the app boots (an update applied) survives it.
 * `MessageService.clear()` can only clear them all, so nothing is cleared while a toast is
 * younger than the grace period, or while a standing warning is open.
 */
export function clearStaleToastsOnNavigation(
    router: Pick<Router, 'events'>,
    messages: MessageService,
    now: () => number = Date.now,
): StaleToasts {
    let lastShown = -Infinity;
    let keptUntil = -Infinity;
    const kept = new Set<ToastMessageOptions>();
    let path: string | null = null;
    const subscription = messages.messageObserver.subscribe(shown => {
        lastShown = now();
        for (const message of [shown].flat()) {
            // An open twin is dropped by preventOpenDuplicates, so it is never shown or closed.
            if ((message.sticky || (message.life ?? 0) >= KEEP_LIFE_MS) && ![...kept].some(open => same(open, message))) {
                kept.add(message);
                keptUntil = Math.max(keptUntil, message.sticky ? Infinity : lastShown + message.life!);
            }
        }
    });
    subscription.add((router.events as Observable<unknown>).pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        map(event => pathOf(event.urlAfterRedirects)),
    ).subscribe(next => {
        const moved = path !== null && next !== path;
        path = next;
        if (kept.size === 0 || now() > keptUntil) {
            kept.clear();
        }
        if (moved && kept.size === 0 && now() - lastShown > TOAST_GRACE_MS) {
            messages.clear();
        }
    }));
    return {
        closed: message => {
            if (message) {
                kept.delete(message);
            }
        },
        unsubscribe: () => subscription.unsubscribe(),
    };
}
