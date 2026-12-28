import { InjectionToken } from '@angular/core';
import { backendBase } from '../../service/backend-url';
import type { StartedConsoleSignIn } from '../../service/console-sign-in';
import { packagedApp } from '../../service/target';

/**
 * Where a provider's dedicated install in `console-session` mode starts a sign-in: the server's start of
 * the console session pickup, which sends the browser to the pickup page on the
 * console's origin. A successful one comes back to the after-sign-in page,
 * which clears the attempt; a refused one comes back to the sign-in page with `signInError`.
 * Null in a packaged app, which has no provider console.
 *
 * The sign-in page sends the user there once (`ConsoleSignInAttempt`); a return to the page
 * without a session shows that the sign-in failed, never another redirect.
 */
export const CONSOLE_SIGN_IN_START = new InjectionToken<() => string | null>('CONSOLE_SIGN_IN_START', {
    providedIn: 'root',
    factory: () => () => packagedApp() ? null : backendBase() + '/auth/console/start',
});

/**
 * Kept for the tab: a redirect that comes back to the sign-in page within this is a failed one. A
 * round through the pickup takes a few seconds; a user who signs in to the console and clicks the
 * bucket again takes longer, and gets a fresh start.
 */
export const CONSOLE_SIGN_IN_RETRY_MS = 15_000;

const STARTED_KEY = 'console_sign_in_started_at';

/**
 * Keeps the sign-in page from sending the user to the console's sign-in in a loop: a console that
 * cannot sign the user in sends them back here, and the page must then stop and say so.
 */
export class ConsoleSignInAttempt implements StartedConsoleSignIn {

    /** `key` keeps another sign-in's record apart from the console page's (`/open`'s, `OPEN_LINK_SIGN_IN`). */
    constructor(private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
                private now: () => number = Date.now,
                private key = STARTED_KEY,
                private retryMs = CONSOLE_SIGN_IN_RETRY_MS) {
    }

    /**
     * Whether a sign-in may start on its own now: none started in the last {@link CONSOLE_SIGN_IN_RETRY_MS}. Where the tab
     * keeps nothing, never: nothing would then stop a loop, so the page offers a button instead.
     */
    mayStart(): boolean {
        const started = this.read();
        if (started === undefined) return false;
        return !started || this.now() - Number(started) > this.retryMs;
    }

    /**
     * Called just before leaving for the console. False when the tab did not keep it, and the page
     * then must not leave on its own: nothing would stop the next visit from leaving again.
     */
    started(): boolean {
        const value = String(this.now());
        this.write(value);
        return this.read() === value;
    }

    /** A sign-in completed: the next visit to the sign-in page may start one. */
    clear(): void {
        try {
            this.storage?.removeItem(this.key);
        } catch { /* storage refused: nothing kept */ }
    }

    /** What is kept: null when nothing, undefined when the tab cannot keep anything. */
    private read(): string | null | undefined {
        if (!this.storage) return undefined;
        try {
            return this.storage.getItem(this.key);
        } catch {
            return undefined;
        }
    }

    private write(value: string): void {
        try {
            this.storage?.setItem(this.key, value);
        } catch { /* storage refused: started() reports it */ }
    }
}

/** `sessionStorage`, or null where the browser refuses it. */
export function tabStorage(): Storage | null {
    try {
        return window.sessionStorage;
    } catch {
        return null;
    }
}

/** Leaves the app for the console's sign-in; a token so specs need not navigate the page. */
export const LEAVE_FOR_CONSOLE = new InjectionToken<(url: string) => void>('LEAVE_FOR_CONSOLE', {
    providedIn: 'root',
    factory: () => url => window.location.assign(url),
});
