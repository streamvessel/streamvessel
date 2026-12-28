import { TestBed } from '@angular/core/testing';
import { GitHubTokenStore, PENDING_PREFIX, StoredGitHubToken } from './github-token.store';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { fakeKeyValueStorage } from '../testing/fake-key-value-storage';

describe('GitHubTokenStore', () => {

    let tokens: GitHubTokenStore;
    let store: Record<string, unknown>;

    beforeEach(() => {
        store = {};
        const storage = fakeKeyValueStorage(store);
        TestBed.configureTestingModule({
            providers: [GitHubTokenStore, { provide: KeyValueStorage, useValue: storage }],
        });
        tokens = TestBed.inject(GitHubTokenStore);
    });

    // GitHub sends durations. Written as they arrive, they mean nothing after a reload,
    // because the moment they were measured from is gone.
    it('anchors the durations GitHub sends to an instant', async () => {
        const before = Date.now();
        await tokens.put('c1', {
            accessToken: 'gho_1', expiresInMs: 28_800_000,
            refreshToken: 'ghr_1', refreshTokenExpiresInMs: 15_897_600_000,
        });

        const held = store['GHT_c1'] as StoredGitHubToken;
        expect(held.expiresAt).toBeGreaterThanOrEqual(before + 28_800_000);
        expect(held.refreshTokenExpiresAt).toBeGreaterThanOrEqual(before + 15_897_600_000);
        expect(held.refreshToken).toBe('ghr_1');
        expect((held as {
            expiresInMs?: number;
        }).expiresInMs).toBeUndefined();
    });

    // The app's own GitHub App issues lasting tokens, so this is the usual case. The
    // store must not invent an expiry for one.
    it('records no expiry for a token that has none', async () => {
        await tokens.put('c1', { accessToken: 'gho_1' });

        const held = store['GHT_c1'] as StoredGitHubToken;
        expect(held.accessToken).toBe('gho_1');
        expect(held.expiresAt).toBeUndefined();
        expect(held.refreshToken).toBeUndefined();
    });

    it('answers with nothing for a connection it never held', async () => {
        await expect(tokens.get('unknown')).resolves.toEqual(null);
    });

    it('forgets a token on request', async () => {
        await tokens.put('c1', { accessToken: 'gho_1' });
        await tokens.remove('c1');
        await expect(tokens.get('c1')).resolves.toEqual(null);
    });

    // A tab killed mid-sign-in never runs the dialog's teardown, so its key is left
    // behind with nothing able to reach it again.
    describe('sweeping abandoned sign-ins', () => {

        const pending = (id: string) => `GHT_${PENDING_PREFIX}${id}`;

        it('stamps a pending sign-in with the moment it was written', async () => {
            const before = Date.now();
            await tokens.putPending(PENDING_PREFIX + 'a', { accessToken: 'gho_1' });

            const held = store[pending('a')] as StoredGitHubToken;
            expect(held.accessToken).toBe('gho_1');
            expect(held.pendingSince).toBeGreaterThanOrEqual(before);
        });

        it('leaves a real connection unstamped, so nothing can sweep it', async () => {
            await tokens.put('c1', { accessToken: 'gho_1' });

            expect((store['GHT_c1'] as StoredGitHubToken).pendingSince).toBeUndefined();
        });

        it('removes one left over from a killed tab', async () => {
            store[pending('old')] = { accessToken: 'gho_old', pendingSince: Date.now() - DAY_MS };

            await tokens.sweepPending();

            expect(store[pending('old')]).toBeUndefined();
        });

        it('keeps a sign-in someone may still be looking at', async () => {
            await tokens.putPending(PENDING_PREFIX + 'fresh', { accessToken: 'gho_fresh' });

            await tokens.sweepPending();

            expect(store[pending('fresh')]).toBeDefined();
        });

        it('leaves a connection\'s own token alone', async () => {
            await tokens.put('c1', { accessToken: 'gho_1' });

            await tokens.sweepPending();

            expect(store['GHT_c1']).toBeDefined();
        });
    });
});

const DAY_MS = 24 * 60 * 60 * 1000;
