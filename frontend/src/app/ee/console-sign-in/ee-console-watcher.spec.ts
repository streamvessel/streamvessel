import { vi, type MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Observable } from 'rxjs';
import { AuthService } from '../../service/auth.service';
import { ConsoleSignInAttempt } from './console-sign-in';
import {
    CONSOLE_WATCHER_LOOP_MS, CONSOLE_WATCHER_MAX_WAIT_MS, CONSOLE_WATCHER_SIGN_OUT, CONSOLE_WATCHER_TIMEOUT_MS, CONSOLE_WATCHER_WINDOW,
    EeConsoleWatcher, NOBODY,
} from './ee-console-watcher';
import { ServerFeatures } from '../../service/server-config/server-features.service';
import { ServerSignIn } from '../../service/server-config/server-config';
import { spyObj } from '../../../testing/spy-obj';

const WATCHER = 'https://console.acme.example/stream-vessel/watcher.html';
const CONSOLE = 'https://console.acme.example';
const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);

/** A page with a hidden frame: what the frame is asked, and a way to answer as the watcher. */
function fakeWindow() {
    const frameWindow = { postMessage: vi.fn() };
    let onLoad: () => void = () => undefined;
    const frame = {
        contentWindow: frameWindow, setAttribute: vi.fn(),
        addEventListener: (type: string, listener: () => void) => { if (type === 'load') onLoad = listener; },
    } as any;
    let onMessage: (event: any) => void = () => undefined;
    const win = {
        addEventListener: (type: string, listener: any) => { if (type === 'message') onMessage = listener; },
        document: {
            createElement: () => frame,
            addEventListener: vi.fn(),
            visibilityState: 'visible',
            body: { appendChild: vi.fn() },
        },
    } as unknown as Window;
    const say = (consoleFingerprint: string, origin = CONSOLE, source: unknown = frameWindow) =>
        onMessage({ origin, source, data: { consoleFingerprint } });
    return { win, frame, frameWindow, say, load: () => onLoad() };
}

describe('EeConsoleWatcher', () => {
    let auth: MockedObject<AuthService>;
    let page: ReturnType<typeof fakeWindow>;
    let now: number;
    let signIn: ServerSignIn;

    beforeEach(() => {
        vi.useFakeTimers();
        now = 1_000_000;
        const kept = new Map<string, string>();
        const storage = {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => void kept.set(key, value),
            removeItem: (key: string) => void kept.delete(key),
        };
        signIn = { mode: 'console-session', google: false, github: false, email: false, consoleWatcher: WATCHER };
        auth = spyObj<AuthService>('AuthService', ['signOutForConsole']);
        auth.consoleFingerprint = ALICE;
        page = fakeWindow();
        TestBed.configureTestingModule({
            providers: [
                provideRouter([]),
                EeConsoleWatcher,
                { provide: AuthService, useValue: auth },
                { provide: ServerFeatures, useValue: { signIn: () => signIn } },
                { provide: CONSOLE_WATCHER_WINDOW, useValue: page.win },
                { provide: CONSOLE_WATCHER_SIGN_OUT, useFactory: () => new ConsoleSignInAttempt(storage, () => now, 'test', CONSOLE_WATCHER_LOOP_MS) },
            ],
        });
    });

    afterEach(() => vi.useRealTimers());

    function confirm(url = '/s3-explorer'): { result: () => boolean | undefined } {
        let result: boolean | undefined;
        (TestBed.inject(EeConsoleWatcher).confirm(url) as Observable<boolean>).subscribe(value => result = value);
        return { result: () => result };
    }

    it('lets the page through when the console\'s user is the session\'s', () => {
        const check = confirm();
        expect(page.frame.src).toBe(WATCHER);
        expect(page.frame.hidden).toBe(true);
        page.say(ALICE);
        expect(check.result()).toBe(true);
        expect(auth.signOutForConsole).not.toHaveBeenCalled();
    });

    it('signs out and signs in again through the console when someone else is signed in there', () => {
        const check = confirm('/s3-explorer?open=c1');
        page.say(BOB);
        expect(check.result()).toBe(false);
        expect(auth.signOutForConsole).toHaveBeenCalledExactlyOnceWith('/s3-explorer?open=c1', false);
    });

    it('signs out when nobody is signed in to the console', () => {
        const check = confirm();
        page.say(NOBODY);
        expect(check.result()).toBe(false);
        expect(auth.signOutForConsole).toHaveBeenCalledWith('/s3-explorer', false);
    });

    it('counts no answer once the frame has loaded as nobody', () => {
        const check = confirm();
        vi.advanceTimersByTime(CONSOLE_WATCHER_TIMEOUT_MS);
        expect(check.result()).toBeUndefined();
        page.load();
        vi.advanceTimersByTime(CONSOLE_WATCHER_TIMEOUT_MS);
        expect(check.result()).toBe(false);
        expect(auth.signOutForConsole).toHaveBeenCalledWith('/s3-explorer', false);
    });

    it('gives up on a frame that never loads', () => {
        const check = confirm();
        vi.advanceTimersByTime(CONSOLE_WATCHER_MAX_WAIT_MS);
        expect(check.result()).toBe(false);
    });

    it('a match forgets an earlier sign-out, so a later change of user signs in again', () => {
        confirm();
        page.say(BOB);
        now += 5_000;
        auth.consoleFingerprint = BOB;
        expect(confirm().result()).toBe(true);
        now += 5_000;
        page.say(ALICE);
        expect(auth.signOutForConsole).toHaveBeenLastCalledWith('/', false);
    });

    it('a session from another sign-in never matches the console', () => {
        auth.consoleFingerprint = null;
        const check = confirm();
        page.say(NOBODY);
        expect(check.result()).toBe(false);
    });

    it('signs an open tab out at once when the console\'s user changes', () => {
        const check = confirm();
        page.say(ALICE);
        expect(check.result()).toBe(true);

        page.say(NOBODY);

        expect(auth.signOutForConsole).toHaveBeenCalledTimes(1);
    });

    it('stops instead of going round again when signing in did not make the two agree', () => {
        confirm();
        page.say(BOB);
        now += 5_000;
        const second = confirm();
        vi.advanceTimersByTime(CONSOLE_WATCHER_MAX_WAIT_MS);
        expect(second.result()).toBe(false);
        expect(auth.signOutForConsole).toHaveBeenLastCalledWith('/s3-explorer', true);
    });

    it('stops even when each check waits out a watcher that never loads', () => {
        confirm();
        vi.advanceTimersByTime(CONSOLE_WATCHER_MAX_WAIT_MS);
        // The logout and the console sign-in take a while too.
        now += CONSOLE_WATCHER_MAX_WAIT_MS + 10_000;
        const second = confirm();
        vi.advanceTimersByTime(CONSOLE_WATCHER_MAX_WAIT_MS);
        expect(second.result()).toBe(false);
        expect(auth.signOutForConsole).toHaveBeenLastCalledWith('/s3-explorer', true);
    });

    it('hears only the watcher\'s own frame and origin', () => {
        const check = confirm();
        page.say(ALICE, 'https://evil.example');
        page.say(ALICE, CONSOLE, {});
        expect(check.result()).toBeUndefined();
        page.say(ALICE);
        expect(check.result()).toBe(true);
    });

    it('asks the watcher, at its own origin only', () => {
        confirm();
        expect(page.frameWindow.postMessage).toHaveBeenCalledWith('ask', CONSOLE);
    });

    it('checks nothing on an install without console sign-in', () => {
        signIn = { ...signIn, mode: 'stream-vessel-login', consoleWatcher: null };
        expect(confirm().result()).toBe(true);
        expect(TestBed.inject(EeConsoleWatcher).settled()).toBe(true);
        expect(page.win.document.body.appendChild).not.toHaveBeenCalled();
    });

    it('signs out where a console-session config names no watcher', () => {
        signIn = { ...signIn, consoleWatcher: null };
        expect(confirm().result()).toBe(false);
        expect(auth.signOutForConsole).toHaveBeenCalledWith('/s3-explorer', false);
    });

    it('is settled only once watching', () => {
        const watcher = TestBed.inject(EeConsoleWatcher);
        expect(watcher.settled()).toBe(false);
        confirm();
        page.say(ALICE);
        expect(watcher.settled()).toBe(true);
    });
});
