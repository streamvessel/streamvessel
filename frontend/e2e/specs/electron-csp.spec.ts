import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';

/**
 * The renderer's Content-Security-Policy is in force. window.ts sets it as a response header from
 * session.webRequest.onHeadersReceived, and the renderer comes from loadFile with no CSP <meta>, so
 * the policy holds only if that hook sees the file:// load. Electron runs it for file:// too, but
 * no doc or other test establishes it: if it stopped, the navigation guard would be the only thing between
 * injected markup and the preload bridge, with every other spec still green.
 *
 * Each probe is markup an injection could plant. The control is the app itself: it booted, so
 * 'self' still admits the bundle.
 */

type Violation = { directive: string; blocked: string };

test.beforeAll(() => {
    resetUserData();
});

test.afterAll(() => {
    resetUserData();
});

test('the CSP blocks injected scripts, eval, frames, objects and <base>, and admits the app itself', async ({ appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });

    const probe = await appPage.evaluate(async () => {
        const violations: Violation[] = [];
        document.addEventListener('securitypolicyviolation', e =>
            violations.push({ directive: e.effectiveDirective, blocked: e.blockedURI }));
        const w = window as unknown as { cspInlineRan?: boolean; cspEvalRan?: boolean };

        const inline = document.createElement('script');
        inline.textContent = 'window.cspInlineRan = true;';
        document.body.append(inline);

        const remote = document.createElement('script');
        remote.src = 'https://csp-probe.invalid/x.js';
        document.body.append(remote);

        const frame = document.createElement('iframe');
        frame.src = 'https://csp-probe.invalid/';
        document.body.append(frame);

        const object = document.createElement('object');
        object.data = 'https://csp-probe.invalid/x.swf';
        document.body.append(object);

        // First, or the app's own <base href> wins and nothing is checked.
        const base = document.createElement('base');
        base.href = 'https://csp-probe.invalid/';
        document.head.prepend(base);
        const baseURI = document.baseURI;

        // A string timer, not eval here: code run through evaluate() is exempt from the CSP.
        setTimeout('window.cspEvalRan = true;', 0);

        // The frame's violation comes back from the browser process, so wait for every kind
        // rather than a fixed turn; the floor gives the timer its chance to run.
        const kinds = ['script-src-elem', 'script-src', 'frame-src', 'object-src', 'base-uri'];
        const started = Date.now();
        while (Date.now() - started < 500
            || (!kinds.every(k => violations.some(v => v.directive === k)) && Date.now() - started < 5_000)) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return { inlineRan: w.cspInlineRan === true, evalRan: w.cspEvalRan === true, baseURI, violations };
    });

    expect.soft(probe.inlineRan, 'an inline <script> ran').toBe(false);
    expect.soft(probe.evalRan, 'a string timer ran').toBe(false);
    expect.soft(probe.baseURI, 'a <base> rewrote relative URLs').not.toContain('csp-probe.invalid');
    const probeUrl = expect.stringContaining('csp-probe.invalid');
    expect.soft(probe.violations, 'violations reported').toEqual(expect.arrayContaining([
        { directive: 'script-src-elem', blocked: 'inline' },
        { directive: 'script-src-elem', blocked: probeUrl },
        { directive: 'script-src', blocked: 'eval' },
        { directive: 'frame-src', blocked: probeUrl },
        { directive: 'object-src', blocked: probeUrl },
        { directive: 'base-uri', blocked: probeUrl },
    ]));
});
