import { COLOR_SCHEME_HINT_KEY, DARK_MODE_CLASS } from './color-scheme.service';

/**
 * src/assets/color-scheme-boot.js runs before the app, so it cannot import the service's names: it
 * repeats them. These specs run the real file, as the test target serves it (`assets` in
 * angular.json, which also serves index.html at /spec-page/), against a fake page, so a rename on
 * either side, a script the page stops loading, or a broken script fails here instead of quietly
 * bringing back a white first paint.
 */
describe('color-scheme-boot.js', () => {
    const frames: HTMLIFrameElement[] = [];

    afterEach(() => frames.splice(0).forEach(frame => frame.remove()));

    /**
     * Loads the real script into a blank same-origin frame whose storage and media query are
     * stubbed, as the page loads it; answers whether it put the dark class on the frame's <html>.
     */
    async function boot(hint: string | null, systemDark: boolean, storageBlocked = false): Promise<boolean> {
        const frame = document.createElement('iframe');
        frames.push(frame);
        document.body.appendChild(frame);
        const win = frame.contentWindow!;
        Object.defineProperty(win, 'localStorage', {
            configurable: true,
            get: () => ({
                getItem: (key: string) => {
                    if (storageBlocked) {
                        throw new DOMException('denied', 'SecurityError');
                    }
                    return key === COLOR_SCHEME_HINT_KEY ? hint : null;
                },
            }),
        });
        win.matchMedia = ((query: string) => ({ matches: query === '(prefers-color-scheme: dark)' && systemDark })) as never;
        const script = win.document.createElement('script');
        script.src = new URL('/assets/color-scheme-boot.js', location.href).href;
        await new Promise<void>((resolve, reject) => {
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('the test target did not serve src/assets/color-scheme-boot.js'));
            win.document.head.appendChild(script);
        });
        return win.document.documentElement.classList.contains(DARK_MODE_CLASS);
    }

    it('is loaded by the page, in <head>, before the app', async () => {
        const page = new DOMParser().parseFromString(await (await fetch('/spec-page/index.html')).text(), 'text/html');
        const script = page.head.querySelector('script[src="assets/color-scheme-boot.js"]');
        expect(script, 'a script element with a src in the head').not.toBeNull();
        // Parser-blocking, so the class is on before the first paint.
        expect(script!.hasAttribute('defer') || script!.hasAttribute('async') || script!.getAttribute('type') === 'module').toBe(false);
    });

    it('paints the bar\'s outline before the app, with no script of its own', async () => {
        const page = new DOMParser().parseFromString(await (await fetch('/spec-page/index.html')).text(), 'text/html');
        expect(page.querySelector('app-root > .sv-app-shell'), 'the shell inside app-root').not.toBeNull();
        // The extension's and desktop's CSP allow no inline script: the boot script is the only one.
        const scripts = [...page.querySelectorAll('script')];
        expect(scripts.every(script => script.hasAttribute('src')), 'every script is a file').toBe(true);
    });

    it('reads the service\'s copy of the setting and sets the service\'s class', async () => {
        expect(await boot('dark', false)).toBe(true);
        expect(await boot('light', true)).toBe(false);
    });

    it('follows the system for System, or when there is no copy yet', async () => {
        expect(await boot('system', true)).toBe(true);
        expect(await boot(null, true)).toBe(true);
        expect(await boot(null, false)).toBe(false);
        expect(await boot('sepia', false)).toBe(false);
    });

    it('leaves the page alone when storage is blocked', async () => {
        expect(await boot(null, true, true)).toBe(false);
    });
});
