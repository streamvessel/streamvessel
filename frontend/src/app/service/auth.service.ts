import { inject, Injectable } from '@angular/core';
import { HttpClient } from "@angular/common/http";
import { combineLatest, defer, merge, Observable, of, ReplaySubject, Subject, Subscription } from "rxjs";
import { catchError, distinctUntilChanged, filter, map, shareReplay, startWith, switchMap, take, tap } from "rxjs/operators";
import { Router } from "@angular/router";
import { FeaturesService } from "./features.service";
import { AnalyticsService } from './analytics.service';
import type { LoginSource } from './login-source';
import { AuthTokenService } from './auth-token.service';
import { usesClientToken } from './client-token';
import { loginAvailable } from './login-availability';
import { backendBase } from './backend-url';
import { CONSOLE_NOT_CONFIRMED } from './console-sign-in';
import { noRetry } from '../interceptors/http-context-tokens';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from "../route-constants";
import { ServerFeatures } from './server-config/server-features.service';

export interface SessionState {
    signedIn: boolean;
    email: string | null;
}

const SIGNED_OUT: SessionState = { signedIn: false, email: null };

export type AccountAccess = 'signed-out' | 'waiting' | 'terms' | 'unavailable' | 'ready';

@Injectable({
    providedIn: 'root'
})
export class AuthService {

    private readonly server = inject(ServerFeatures);

    // Read per use: a build that leaves the server to the user learns it after this exists.
    get BACKEND_ROUTE(): string {
        return backendBase();
    }

    get AUTH_ROUTE(): string {
        return this.BACKEND_ROUTE + '/auth';
    }

    readonly SAVED_REQUEST_PATH_KEY = "savedRequestPath";

    readonly SAVED_LOGIN_SOURCE_KEY = "savedLoginSource";

    /** Shared by every `saveStamped`/`readStamped` value — the saved request path and the
     *  saved login source both use this same resume window. */
    private readonly STAMPED_VALUE_TTL_MS = 60 * 60 * 1000;

    private signingOut = false;

    private readonly webSession$$ = new ReplaySubject<SessionState>(1);

    private webSessionProbed = false;

    private signInConfirmed = false;

    /**
     * The fingerprint of the console session this web session was signed in from, from
     * the last sign-in check; null for any other sign-in. `ConsoleWatcher` compares it with the console's.
     */
    consoleFingerprint: string | null = null;

    /**
     * Live on packaged builds. On web it is seeded once and then updated by the
     * sign-ins and sign-outs this app performs; it does not poll or watch other tabs.
     */
    private webSessionRefresh?: Subscription;

    private readonly session$: Observable<SessionState> = defer(() => {
        if (!loginAvailable(this.featuresService)) {
            return of(SIGNED_OUT);
        }
        if (usesClientToken()) {
            return combineLatest([this.authToken.signedIn$, this.authToken.email$]).pipe(
                map(([signedIn, email]) => ({ signedIn, email })));
        }
        if (!this.webSessionProbed) {
            this.refreshWebSession();
        }
        return this.webSession$$.asObservable();
    });

    readonly signedIn$ = this.session$.pipe(map(s => s.signedIn), distinctUntilChanged());

    readonly signedInEmail$ = this.session$.pipe(map(s => s.email), distinctUntilChanged());

    /** Null when signed out; changes whenever the signed-in account changes. For caches of account data. */
    readonly sessionKey$ = this.session$.pipe(
        map(s => s.signedIn ? `in:${s.email ?? ''}` : null), distinctUntilChanged());

    private readonly registrationChanged$ = new Subject<void>();

    /**
     * How far into the account this client has got: not signed in, still asking, signed in but
     * the terms are outstanding, asked and could not reach it, or readable. Answers only for
     * targets that carry a client token — elsewhere it reads signed out whatever the session says.
     */
    readonly accountAccess$: Observable<AccountAccess> = merge(this.authToken.signedIn$, this.registrationChanged$).pipe(
        switchMap(() => this.authToken.token
            ? this.registrationCompleted$().pipe(
                map((accepted): AccountAccess => accepted ? 'ready' : 'terms'),
                catchError(() => of<AccountAccess>('unavailable')),
                startWith<AccountAccess>('waiting'))
            : of<AccountAccess>('signed-out')),
        shareReplay({ bufferSize: 1, refCount: true }),
    );

    /** Never emits while the answer is in flight: a reader taking one value would settle on it. */
    readonly accountReady$: Observable<boolean> = this.accountAccess$.pipe(
        filter(state => state !== 'waiting'),
        map(state => state === 'ready'),
    );

    constructor(private http: HttpClient, private router: Router, private featuresService: FeaturesService, private analyticsService: AnalyticsService, private authToken: AuthTokenService) {
    }

    /**
     * Whether the terms are accepted, or there is no profile page to accept them on. Asked either
     * way: the answer shows the session stuck. Same on a session and a client token.
     */
    registrationCompleted$(): Observable<boolean> {
        return this.http.get<{ status: boolean }>(this.BACKEND_ROUTE + '/api/users/me/registration', noRetry())
            .pipe(map(response => response.status || !this.server.profilePage()));
    }

    registrationChanged(): void {
        this.recheckAccountAccess();
    }

    /** Ask the server again, discarding whatever the last answer was. */
    recheckAccountAccess(): void {
        this.registrationChanged$.next();
    }

    isUserLoggedIn(): Observable<boolean> {
        if (!loginAvailable(this.featuresService)) {
            return of(false)
        }
        if (usesClientToken()) {
            return this.authToken.signedIn$.pipe(take(1), tap(status => this.signInConfirmed = status === true));
        }
        return this.http.get<any>(this.AUTH_ROUTE).pipe(
            map(response => {
                this.consoleFingerprint = typeof response?.consoleFingerprint === 'string'
                    ? response.consoleFingerprint : null;
                return response.status;
            }),
            catchError((error) => {
                console.error('An error while checking isUserLoggedIn:', error);
                return of(false);
            }),
            tap(status => this.signInConfirmed = status === true),
        )
    }

    /**
     * Signs out because the console's user is not, or cannot be shown to be, this session's (`ConsoleWatcher`). Normally it then
     * signs in again through the console, back to `returnUrl`. With `stop`, it stops on the sign-in
     * page and says the console sign-in could not be confirmed, so a watcher that keeps disagreeing
     * cannot send the user round in a loop.
     */
    signOutForConsole(returnUrl: string, stop: boolean): void {
        if (this.signingOut) {
            return;
        }
        this.signingOut = true;
        const then = () => {
            if (stop) {
                this.saveRequestPath(returnUrl);
                void this.router.navigate(['/', 'login'],
                    { queryParams: { error: 'sign_in_failed', signInError: CONSOLE_NOT_CONFIRMED } });
            } else {
                this.login(returnUrl, 'forced');
            }
        };
        // Whether or not the server answers, the app goes on signed out.
        this.endWebSession(then, () => {
            this.sessionChanged(false);
            then();
        });
    }

    /**
     * Whether the last sign-in check said signed in, and no sign-out has happened since. Lets a
     * route guard that runs on every navigation skip the request once the session is known; an
     * expired session is still caught by the 401 interceptor.
     */
    isSignInConfirmed(): boolean {
        return this.signInConfirmed;
    }

    login(afterLoginRedirectUrl: string | undefined, source: LoginSource) {
        if (!loginAvailable(this.featuresService)) {
            return;
        }
        if (afterLoginRedirectUrl)
            this.saveRequestPath(afterLoginRedirectUrl);
        this.saveLoginSource(source);
        void this.router.navigate(['/', 'login'])
    }

    logout() {
        if (!loginAvailable(this.featuresService) || this.signingOut) {
            return;
        }
        this.signingOut = true;
        this.analyticsService.trackLogout();
        if (usesClientToken()) {
            this.logoutPackaged();
            return;
        }
        this.endWebSession(
            () => void this.router.navigate(['/', 'login']),
            err => console.error('Logout failed', err));
    }

    /** `POST /logout`, then `signedOut` once the server has ended the session, or `failed`. */
    private endWebSession(signedOut: () => void, failed: (err: unknown) => void): void {
        this.http.post<any>(this.BACKEND_ROUTE + '/logout', '').subscribe({
            next: () => {
                this.signingOut = false;
                this.sessionChanged(false);
                signedOut();
            },
            error: (err) => {
                this.signingOut = false;
                failed(err);
            }
        });
    }

    /**
     * Clears locally whether or not the revoke lands. That is also the escape from
     * the one residual lockout: with the host grant revoked the startup reconcile is
     * skipped, so no 401 ever arrives to clear a stale token.
     */
    private logoutPackaged() {
        const finish = () => {
            this.signingOut = false;
            this.signInConfirmed = false;
            void this.authToken.clear().then(() => this.router.navigate(['/', 'login']));
        };
        // A revoked host grant answers status 0, which RetryInterceptor would re-send.
        this.http.delete(this.AUTH_ROUTE + '/token', noRetry()).subscribe({ next: finish, error: finish });
    }

    /** Re-checks the web session after the server was out of reach, when the last check failed and
     *  read as signed out. A packaged app's token needs no check. */
    recheckSession(): void {
        if (!usesClientToken() && this.webSessionProbed) {
            this.refreshWebSession();
        }
    }

    /** The app performed a sign-in or sign-out, so the bar is told rather than asking. */
    sessionChanged(signedIn: boolean): void {
        if (!signedIn) {
            this.signInConfirmed = false;
            this.consoleFingerprint = null;
        }
        if (usesClientToken()) {
            return;
        }
        if (signedIn) {
            this.refreshWebSession();
        } else {
            this.webSession$$.next(SIGNED_OUT);
        }
    }

    private refreshWebSession(): void {
        this.webSessionProbed = true;
        // Last started wins: an earlier slow probe must not land after a newer answer.
        this.webSessionRefresh?.unsubscribe();
        this.webSessionRefresh = this.isUserLoggedIn().pipe(
            switchMap(signedIn => signedIn
                // Only when signed in: NotAuthorizedInterceptor turns a /be/api 401
                // into a redirect to /login.
                ? this.http.get<{ email: string }>(this.BACKEND_ROUTE + '/api/users/me').pipe(
                    map(user => ({ signedIn: true, email: user?.email ?? null })),
                    catchError(() => of({ signedIn: true, email: null })))
                : of(SIGNED_OUT)),
        ).subscribe(state => this.webSession$$.next(state));
    }

    saveRequestPath(url: string) {
        // Resuming onto a login page would send the user straight back to it.
        if (!url || url.startsWith('/' + AFTER_LOGIN_AND_REGISTRATION_PATH) || url.startsWith('/login')) {
            return;
        }
        this.saveStamped(this.SAVED_REQUEST_PATH_KEY, 'path', url);
    }

    /** Where the user will be sent after signing in, without consuming it: the login page reads
     *  it to say what the sign-in is for. */
    peekSavedRequestPath(): string | null {
        return this.readStamped(this.SAVED_REQUEST_PATH_KEY, 'path');
    }

    /** One-shot: always clears the entry, whether or not it held a usable path. */
    takeSavedRequestPath(): string | null {
        const path = this.readStamped(this.SAVED_REQUEST_PATH_KEY, 'path');
        localStorage.removeItem(this.SAVED_REQUEST_PATH_KEY);
        return path;
    }

    /** Remembers which prompt sent someone to /login, the same way `saveRequestPath` remembers
     *  where to send them back — see `peekLoginSource` for why it isn't consumed here. */
    saveLoginSource(source: LoginSource): void {
        this.saveStamped(this.SAVED_LOGIN_SOURCE_KEY, 'source', source);
    }

    /**
     * The prompt that led here, or 'direct' when none was recorded, it aged out, or the
     * browser that saved it is not the one asking (a magic link opened elsewhere).
     *
     * Never consumes the entry, unlike `takeSavedRequestPath`: a magic link verified in a
     * second tab, or a retry after an abandoned attempt, still needs to read it. That's
     * what makes `clearLoginSource` necessary as a separate step.
     */
    peekLoginSource(): LoginSource {
        return (this.readStamped(this.SAVED_LOGIN_SOURCE_KEY, 'source') as LoginSource | null) ?? 'direct';
    }

    /** Blanks a value `peekLoginSource` would otherwise keep past its one use. Called from
     *  `RoutingService.routeAfterLogin$`, the one route every successful login passes
     *  through, once the login it was attributed to has actually happened — left stale, it
     *  would misattribute a later, unrelated sign-in within the resume window. */
    clearLoginSource(): void {
        localStorage.removeItem(this.SAVED_LOGIN_SOURCE_KEY);
    }

    /** Serializes `{ [field]: value, savedAt: now }` into `key`. Best-effort: storage being
     *  disabled or full must never block the navigation the caller is making. */
    private saveStamped(key: string, field: string, value: string): void {
        try {
            localStorage.setItem(key, JSON.stringify({ [field]: value, savedAt: Date.now() }));
        } catch {
            // Storage may be disabled or full.
        }
    }

    /** Reads back a `saveStamped` value, or null when missing, corrupt, or older than the
     *  resume window. Never removes the entry itself — a consuming caller does that. */
    private readStamped(key: string, field: string): string | null {
        const raw = localStorage.getItem(key);
        if (!raw) {
            return null;
        }

        let stored: Record<string, unknown>;
        try {
            stored = JSON.parse(raw);
        } catch {
            return null;
        }
        // JSON.parse accepts `null`, a number, or a string as top-level values too;
        // stored[field] below would throw on any of those rather than reading a property.
        if (!stored || typeof stored !== 'object') {
            return null;
        }

        const value = stored[field];
        const savedAt = stored['savedAt'];
        const age = Date.now() - (savedAt as number);
        const isUsable = typeof value === 'string' && value !== ''
            && typeof savedAt === 'number'
            && age >= 0 && age <= this.STAMPED_VALUE_TTL_MS;
        return isUsable ? value as string : null;
    }
}
