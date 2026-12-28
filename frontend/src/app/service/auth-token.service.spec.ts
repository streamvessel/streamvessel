import { TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { take, toArray } from 'rxjs/operators';
import { AuthTokenService, CLIENT_TOKEN_KEY } from './auth-token.service';
import { KeyValueStorage } from './runtime/key-value-storage';
import { FakeKeyValueStorage } from './runtime/testing/fake-key-value-storage';
import { StoredToken } from './client-token';

const MAX_DELAY_MS = 2_147_483_647;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

describe('AuthTokenService', () => {
    let storage: FakeKeyValueStorage;
    let service: AuthTokenService;

    const stored = (overrides: Partial<StoredToken> = {}): StoredToken => ({
        token: 'svcs_abc',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        email: 'user@example.com',
        ...overrides,
    });

    beforeEach(() => {
        storage = new FakeKeyValueStorage();
        TestBed.configureTestingModule({
            providers: [{ provide: KeyValueStorage, useValue: storage }],
        });
        service = TestBed.inject(AuthTokenService);
    });

    function iso(offsetMs: number): string {
        return new Date(Date.now() + offsetMs).toISOString();
    }

    it('signs the user out when the token reaches its expiry', fakeAsync(() => {
        void service.store({ token: 't', expiresAt: iso(5000), email: 'a@b.c' });
        flushMicrotasks();

        tick(4999);
        expect(service.token).toBe('t');

        tick(2);
        flushMicrotasks();
        expect(service.token).toBeNull();
    }));

    it('never asks setTimeout for a delay it would saturate', async () => {
        const delays: number[] = [];
        vi.spyOn(window, 'setTimeout').mockImplementation(((_fn: unknown, delay?: number) => {
            delays.push(delay ?? 0);
            return 0;
        }) as unknown as typeof window.setTimeout);

        await service.store({ token: 't', expiresAt: iso(THIRTY_DAYS_MS), email: 'a@b.c' });

        // A real setTimeout saturates above 2^31-1 ms and fires immediately, so a
        // 30-day token would sign the user out the moment they signed in.
        expect(delays).toEqual([MAX_DELAY_MS]);
    });

    it('re-arms until the expiry actually arrives', fakeAsync(() => {
        void service.store({ token: 't', expiresAt: iso(THIRTY_DAYS_MS), email: 'a@b.c' });
        flushMicrotasks();

        tick(MAX_DELAY_MS);
        flushMicrotasks();
        expect(service.token, 'five days still to run').toBe('t');

        tick(THIRTY_DAYS_MS - MAX_DELAY_MS + 1);
        flushMicrotasks();
        expect(service.token).toBeNull();
    }));

    it('treats an expiry as involuntary and a sign-out as not', fakeAsync(() => {
        let invalidations = 0;
        service.invalidated$.subscribe(() => invalidations++);

        void service.store({ token: 't', expiresAt: iso(1000), email: 'a@b.c' });
        flushMicrotasks();
        tick(1001);
        flushMicrotasks();
        expect(invalidations).toBe(1);

        void service.store({ token: 't2', expiresAt: iso(1000), email: 'a@b.c' });
        flushMicrotasks();
        void service.clear();
        flushMicrotasks();
        tick(2000);
        flushMicrotasks();
        expect(invalidations, 'a deliberate sign-out is not').toBe(1);
    }));

    it('starts signed out when storage cannot be read', async () => {
        // The APP_INITIALIZER awaits hydrate(); an unhandled rejection here stops
        // Angular bootstrapping at all.
        const failing = new AuthTokenService({
            get: () => Promise.reject(new Error('Extension context invalidated')),
            set: () => Promise.resolve(),
            remove: () => Promise.resolve(),
        } as unknown as KeyValueStorage);

        await expect(failing.hydrate()).resolves.not.toThrow();

        expect(failing.token).toBeNull();
        expect(await firstValueFrom(failing.signedIn$)).toBe(false);
    });

    it('starts signed out', async () => {
        expect(service.token).toBeNull();
        expect(await firstValueFrom(service.signedIn$)).toBe(false);
        expect(await firstValueFrom(service.email$)).toBeNull();
    });

    it('hydrates a stored token', async () => {
        await storage.set(CLIENT_TOKEN_KEY, stored());

        await service.hydrate();

        expect(service.token).toBe('svcs_abc');
        expect(await firstValueFrom(service.signedIn$)).toBe(true);
        expect(await firstValueFrom(service.email$)).toBe('user@example.com');
    });

    // Without this the interceptor presents a token the backend will 401, and
    // isUserLoggedIn() answers true, which is the stale-token loop the design
    // is built to avoid.
    it('drops an expired token during hydration and removes it from storage', async () => {
        await storage.set(CLIENT_TOKEN_KEY, stored({ expiresAt: new Date(Date.now() - 1).toISOString() }));

        await service.hydrate();

        expect(service.token).toBeNull();
        expect(storage.store.has(CLIENT_TOKEN_KEY)).toBe(false);
    });

    it('drops a malformed stored value rather than throwing', async () => {
        await storage.set(CLIENT_TOKEN_KEY, { nonsense: true });

        await service.hydrate();

        expect(service.token).toBeNull();
        expect(storage.store.has(CLIENT_TOKEN_KEY)).toBe(false);
    });

    it('stores a token and publishes it', async () => {
        // One object, compared with itself: stored() recomputes expiresAt from
        // Date.now(), so two calls differ whenever a millisecond ticks between them.
        const token = stored();
        await service.store(token);

        expect(storage.store.get(CLIENT_TOKEN_KEY)).toEqual(token);
        expect(service.token).toBe('svcs_abc');
        expect(await firstValueFrom(service.signedIn$)).toBe(true);
    });

    // Two requests in flight when the token dies both get a 401 and both invalidate.
    it('announces one sign-out when two callers invalidate at once', async () => {
        await service.store(stored());
        let invalidations = 0;
        service.invalidated$.subscribe(() => invalidations++);

        await Promise.all([service.invalidate(), service.invalidate()]);

        expect(invalidations).toBe(1);
        expect(service.token).toBeNull();
    });

    it('clears the token from memory and from storage', async () => {
        await service.store(stored());

        await service.clear();

        expect(service.token).toBeNull();
        expect(storage.store.has(CLIENT_TOKEN_KEY)).toBe(false);
        expect(await firstValueFrom(service.signedIn$)).toBe(false);
    });

    // The top bar re-renders on every emission, so an unrelated write must not produce one.
    it('does not re-emit signedIn$ when clearing an already-empty token', async () => {
        const seen = firstValueFrom(service.signedIn$.pipe(take(2), toArray()));

        await service.clear();
        await service.store(stored());

        expect(await seen).toEqual([false, true]);
    });
});
