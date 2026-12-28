import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { distinctUntilChanged, map } from 'rxjs/operators';
import { KeyValueStorage } from './runtime/key-value-storage';
import { StoredToken } from './client-token';

export const CLIENT_TOKEN_KEY = 'auth.clientToken';

/** setTimeout saturates above this and fires at once, so a longer wait is re-armed. */
const MAX_DELAY_MS = 2_147_483_647;

/**
 * Owns the server client token for packaged builds.
 *
 * Deliberately has no HttpClient dependency: AuthTokenInterceptor injects this
 * service, so a request issued here would re-enter its own interceptor. The
 * startup reconcile is fired from the APP_INITIALIZER instead.
 */
@Injectable({ providedIn: 'root' })
export class AuthTokenService {

    private readonly state$ = new BehaviorSubject<StoredToken | null>(null);

    private readonly invalidated$$ = new Subject<void>();

    /** The session ended without the user asking: expired, or revoked elsewhere. */
    readonly invalidated$: Observable<void> = this.invalidated$$.asObservable();

    private expiryTimer?: ReturnType<typeof setTimeout>;

    private markHydrated!: () => void;

    /**
     * Settles once the first `hydrate()` has read the stored token. Until then `signedIn$` reads
     * false whether or not a token is stored, so a startup step that must tell the two apart waits
     * on this first. Never settles where `hydrate()` is not called (login off, no client token).
     */
    readonly hydrated: Promise<void> = new Promise(resolve => this.markHydrated = resolve);

    readonly signedIn$: Observable<boolean> =
        this.state$.pipe(map(state => !!state), distinctUntilChanged());

    readonly email$: Observable<string | null> =
        this.state$.pipe(map(state => state?.email ?? null), distinctUntilChanged());

    constructor(private storage: KeyValueStorage) {
    }

    /** Read synchronously; the interceptor runs on a synchronous path. */
    get token(): string | null {
        return this.state$.value?.token ?? null;
    }

    async hydrate(): Promise<void> {
        // A storage failure must not stop the app booting: degrade to signed out.
        const stored = await this.storage.get<StoredToken>(CLIENT_TOKEN_KEY).catch(() => undefined);
        if (!this.isUsable(stored)) {
            if (stored !== undefined) {
                await this.storage.remove(CLIENT_TOKEN_KEY).catch(() => undefined);
            }
            this.disarmExpiry();
            this.state$.next(null);
            this.markHydrated();
            return;
        }
        this.state$.next(stored);
        this.armExpiry(stored.expiresAt);
        this.markHydrated();
    }

    async store(token: StoredToken): Promise<void> {
        await this.storage.set(CLIENT_TOKEN_KEY, token);
        this.state$.next(token);
        this.armExpiry(token.expiresAt);
    }

    async clear(): Promise<void> {
        this.disarmExpiry();
        // Before the await: a second caller arriving mid-clear must already see no token.
        this.state$.next(null);
        await this.storage.remove(CLIENT_TOKEN_KEY);
    }

    /** For an expiry or a 401; clear() is the user's own sign-out. */
    async invalidate(): Promise<void> {
        const hadToken = this.state$.value !== null;
        await this.clear();
        if (hadToken) {
            this.invalidated$$.next();
        }
    }

    private armExpiry(expiresAt: string): void {
        this.disarmExpiry();
        const remaining = Date.parse(expiresAt) - Date.now();
        if (isNaN(remaining)) {
            return;
        }
        if (remaining <= 0) {
            void this.invalidate();
            return;
        }
        this.expiryTimer = setTimeout(() => this.armExpiry(expiresAt), Math.min(remaining, MAX_DELAY_MS));
    }

    private disarmExpiry(): void {
        if (this.expiryTimer) {
            clearTimeout(this.expiryTimer);
            this.expiryTimer = undefined;
        }
    }

    private isUsable(stored: StoredToken | undefined): stored is StoredToken {
        if (!stored || typeof stored.token !== 'string' || typeof stored.expiresAt !== 'string') {
            return false;
        }
        const expiry = Date.parse(stored.expiresAt);
        return !isNaN(expiry) && expiry > Date.now();
    }
}
