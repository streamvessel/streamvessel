import { Inject, Injectable, InjectionToken, NgZone } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, ReplaySubject, filter, first, map, of, race, switchMap, timer } from 'rxjs';
import { AuthService } from '../../service/auth.service';
import type { ConsoleWatcher } from '../../service/console-watcher';
import { ConsoleSignInAttempt, tabStorage } from './console-sign-in';
import { ServerFeatures } from '../../service/server-config/server-features.service';
import { signInMode } from '../../service/sign-in-methods';

/** What the watcher says when nobody is signed in to the console. */
export const NOBODY = 'none';

/** How long a page waits for the watcher's answer once its frame has loaded; no answer counts as nobody. */
export const CONSOLE_WATCHER_TIMEOUT_MS = 3_000;

/** The longest a page waits for the watcher at all, however slowly its frame loads. */
export const CONSOLE_WATCHER_MAX_WAIT_MS = 15_000;

/**
 * How long a sign-out by the watcher is remembered. Longer than one whole round (the wait, the
 * logout and the console sign-in), so a watcher that never answers cannot outlast it; a match
 * clears it at once.
 */
export const CONSOLE_WATCHER_LOOP_MS = 2 * 60_000;

/** The tab's last sign-out by the watcher: a second within `CONSOLE_WATCHER_LOOP_MS` stops instead of looping. */
export const CONSOLE_WATCHER_SIGN_OUT = new InjectionToken<ConsoleSignInAttempt>('CONSOLE_WATCHER_SIGN_OUT', {
    providedIn: 'root',
    factory: () => new ConsoleSignInAttempt(tabStorage(), Date.now, 'console_watcher_sign_out_at', CONSOLE_WATCHER_LOOP_MS),
});

/** The page the watcher's frame is added to; a token so specs need not touch the real one. */
export const CONSOLE_WATCHER_WINDOW = new InjectionToken<Window>('CONSOLE_WATCHER_WINDOW', {
    providedIn: 'root',
    factory: () => window,
});

/**
 * Keeps a provider's console-session install on the console's user: a hidden frame of
 * the console watcher says which console session is signed in, and the app signs out when that is
 * not this session's. Contract: `backend/ee/docs/design-notes/console-session-pickup.md`, "The console watcher".
 */
@Injectable()
export class EeConsoleWatcher implements Pick<ConsoleWatcher, 'settled' | 'confirm'> {

    private readonly answers = new ReplaySubject<string>(1);
    private readonly loaded = new ReplaySubject<void>(1);
    private frame: HTMLIFrameElement | null = null;
    private origin: string | null = null;
    /** Set once a page has been let through: later answers are compared as they come. */
    private watching = false;

    constructor(private server: ServerFeatures,
                private auth: AuthService,
                private router: Router,
                private zone: NgZone,
                @Inject(CONSOLE_WATCHER_SIGN_OUT) private signOuts: ConsoleSignInAttempt,
                @Inject(CONSOLE_WATCHER_WINDOW) private win: Window) {
    }

    /** Whether a signed-in page may open without asking: not a console-session install, or already watching. */
    settled(): boolean {
        return signInMode(this.server) !== 'console-session' || this.watching;
    }

    /**
     * For the signed-in guard: true when the console's user is this session's, or when this is not
     * a console-session install. Otherwise it signs out and answers false; so does a console-session
     * install whose config names no watcher (one read before the watcher existed).
     */
    confirm(url: string): Observable<boolean> {
        if (signInMode(this.server) !== 'console-session') {
            return of(true);
        }
        const watcher = this.server.signIn()?.consoleWatcher;
        if (!watcher) {
            this.signOut(url);
            return of(false);
        }
        this.start(watcher);
        if (!this.watching) {
            // Once watching, the latest answer is current: the watcher tells every change.
            this.ask();
        }
        // The wait starts once the frame has loaded, so a slow network is not taken for silence.
        const silence = race(
            this.loaded.pipe(first(), switchMap(() => timer(CONSOLE_WATCHER_TIMEOUT_MS))),
            timer(CONSOLE_WATCHER_MAX_WAIT_MS),
        ).pipe(map(() => NOBODY));
        return race(this.answers.pipe(first()), silence).pipe(
            map(fingerprint => {
                if (this.matches(fingerprint)) {
                    this.watching = true;
                    this.signOuts.clear();
                    return true;
                }
                this.signOut(url);
                return false;
            }),
        );
    }

    private matches(fingerprint: string): boolean {
        return fingerprint !== NOBODY && fingerprint === this.auth.consoleFingerprint;
    }

    private start(watcher: string): void {
        if (this.frame) {
            return;
        }
        const doc = this.win.document;
        this.origin = new URL(watcher).origin;
        const frame = doc.createElement('iframe');
        frame.src = watcher;
        frame.title = 'Console sign-in check';
        frame.hidden = true;
        frame.setAttribute('aria-hidden', 'true');
        frame.referrerPolicy = 'no-referrer';
        frame.addEventListener('load', () => this.loaded.next());
        this.frame = frame;
        // Outside Angular: every message on the page would otherwise run change detection.
        this.zone.runOutsideAngular(() => {
            this.win.addEventListener('message', event => this.heard(event));
            // A tab shown again asks once more, in case a message was missed while it slept.
            doc.addEventListener('visibilitychange', () => {
                if (doc.visibilityState === 'visible') {
                    this.ask();
                }
            });
        });
        doc.body.appendChild(frame);
        this.answers.pipe(filter(() => this.watching)).subscribe(fingerprint => {
            if (!this.matches(fingerprint)) {
                this.signOut(this.router.url);
            }
        });
    }

    private heard(event: MessageEvent): void {
        const data = event.data as { consoleFingerprint?: unknown } | null;
        if (event.origin !== this.origin || event.source !== this.frame?.contentWindow
            || typeof data?.consoleFingerprint !== 'string') {
            return;
        }
        // Back inside Angular: an answer can sign out and navigate.
        this.zone.run(() => this.answers.next(data.consoleFingerprint as string));
    }

    /** Asks the watcher to say again; one that has not loaded yet says it on load. */
    private ask(): void {
        if (this.origin) {
            this.frame?.contentWindow?.postMessage('ask', this.origin);
        }
    }

    private signOut(url: string): void {
        this.watching = false;
        // A second sign-out within the retry window means signing in again did not help.
        const stop = !this.signOuts.mayStart() || !this.signOuts.started();
        this.auth.signOutForConsole(url, stop);
    }
}
