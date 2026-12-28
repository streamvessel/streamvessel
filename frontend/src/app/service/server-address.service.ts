import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { KeyValueStorage } from './runtime/key-value-storage';
import { backendOrigin, defaultBackendOrigin, useChosenServer } from './backend-url';
import { serverChangeable } from './target';
import { isLocalAddress } from '../utils/local-address';

const STORAGE_KEY = 'server_address';

/** An address the app will not sign in to. The message is for the user. */
export class InvalidServerAddress extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InvalidServerAddress';
    }
}

/**
 * The origin of a server the user typed. A sign-in sends an email code or an account token
 * on every request, so plain http is refused unless there is no network in between.
 * Only the origin is kept: the app adds the backend prefix itself, and a host grant names
 * an origin.
 */
export function normalizeServerAddress(input: string): string {
    const trimmed = (input ?? '').trim();
    let parsed: URL;
    try {
        parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed);
    } catch {
        throw new InvalidServerAddress('That does not look like a server address.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new InvalidServerAddress('A server address must start with https:// or http://.');
    }
    if (parsed.protocol === 'http:' && !isLocalAddress(parsed.hostname)) {
        throw new InvalidServerAddress(
            'Use https:// — plain http is allowed only to this computer or a private network address.');
    }
    if (parsed.username || parsed.password) {
        throw new InvalidServerAddress('Leave the user name and password out of the address.');
    }
    return parsed.origin;
}

/**
 * The server a packaged app signs in to when the user picked one other than the build's
 * (see `serverChangeable`). Kept in KeyValueStorage and handed to `backend-url` once at
 * startup, so every caller of `backendOrigin()` stays synchronous. Nothing stored means
 * the build's own server. On web it does nothing.
 */
@Injectable({ providedIn: 'root' })
export class ServerAddressService {

    private hydrated?: Promise<void>;

    private readonly changed$$ = new Subject<void>();

    /** Each time the user picks another server or goes back to the build's. */
    readonly changed$: Observable<void> = this.changed$$.asObservable();

    constructor(private storage: KeyValueStorage) {
    }

    /** Idempotent: every startup step that reaches the backend awaits the same read. */
    hydrate(): Promise<void> {
        this.hydrated ??= this.read();
        return this.hydrated;
    }

    /** The origin in use. */
    get current(): string {
        return backendOrigin();
    }

    /** The build's own server, which `useDefault()` returns to. */
    get default(): string {
        return defaultBackendOrigin();
    }

    /** Validates, stores and starts using the address; resolves with the origin in use. */
    async save(input: string): Promise<string> {
        const origin = normalizeServerAddress(input);
        if (origin === defaultBackendOrigin()) {
            await this.useDefault();
            return origin;
        }
        await this.storage.set(STORAGE_KEY, origin);
        useChosenServer(origin);
        this.changed$$.next();
        return origin;
    }

    /** Forgets the user's choice, so the build's own server is used again. */
    async useDefault(): Promise<void> {
        await this.storage.remove(STORAGE_KEY);
        useChosenServer('');
        this.changed$$.next();
    }

    private async read(): Promise<void> {
        if (!serverChangeable()) {
            return;
        }
        try {
            const stored = await this.storage.get<string>(STORAGE_KEY);
            if (typeof stored === 'string') {
                useChosenServer(normalizeServerAddress(stored));
            }
        } catch {
            // Unreadable or no longer valid: the build's own server is used.
        }
    }
}
