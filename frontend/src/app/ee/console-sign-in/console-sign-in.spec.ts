import { TestBed } from '@angular/core/testing';
import { CONSOLE_SIGN_IN_RETRY_MS, CONSOLE_SIGN_IN_START, ConsoleSignInAttempt } from './console-sign-in';

describe('CONSOLE_SIGN_IN_START', () => {
    it('starts at the server\'s console session pickup, on the app\'s own origin', () => {
        expect(TestBed.inject(CONSOLE_SIGN_IN_START)()).toBe('/be/auth/console/start');
    });
});

class MemoryStorage {
    values = new Map<string, string>();
    getItem(key: string): string | null { return this.values.get(key) ?? null; }
    setItem(key: string, value: string): void { this.values.set(key, value); }
    removeItem(key: string): void { this.values.delete(key); }
}

describe('ConsoleSignInAttempt', () => {
    let now: number;
    let storage: MemoryStorage;
    let attempt: ConsoleSignInAttempt;

    beforeEach(() => {
        now = 1_000_000;
        storage = new MemoryStorage();
        attempt = new ConsoleSignInAttempt(storage, () => now);
    });

    it('starts once, then not again within the retry window, so a failed sign-in never loops', () => {
        expect(attempt.mayStart()).toBe(true);
        expect(attempt.started()).toBe(true);
        now += 5_000;
        expect(attempt.mayStart()).toBe(false);
        now += CONSOLE_SIGN_IN_RETRY_MS;
        expect(attempt.mayStart()).toBe(true);
    });

    it('starts again after Try again', () => {
        attempt.started();
        attempt.clear();
        expect(attempt.mayStart()).toBe(true);
    });

    it('never starts on its own where the tab keeps nothing', () => {
        expect(new ConsoleSignInAttempt(null).mayStart()).toBe(false);
        const refusing = {
            getItem: () => { throw new Error('denied'); },
            setItem: () => { throw new Error('denied'); },
            removeItem: () => { throw new Error('denied'); },
        };
        const blocked = new ConsoleSignInAttempt(refusing);
        expect(blocked.mayStart()).toBe(false);
        expect(blocked.started()).toBe(false);
    });

    it('reports a start the tab did not keep', () => {
        vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
        expect(attempt.mayStart()).toBe(true);
        expect(attempt.started()).toBe(false);
    });
});
