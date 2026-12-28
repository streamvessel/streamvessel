import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';

/**
 * The window loads only the app, in two layers:
 *
 * - Nothing dropped loads in it: `navigateOnDragDrop: false` (web-preferences.ts), which is
 *   Electron's default, stated there so it cannot change unseen; web-preferences.test.ts holds it.
 * - will-navigate refuses a file: URL outside the bundle's folder (url-guard.ts). It used to admit
 *   any file on the disk.
 *
 * The drop below is dispatched through CDP (Input.dispatchDragEvent), so it goes
 * through Chromium's drag handling as a file dragged from the desktop does, not a synthetic event
 * with no default. It is the behaviour the preference protects, but it was not seen to navigate
 * even with the preference true and the old URL guard, so it alone could not catch a regression;
 * the unit test of the preference can.
 */

let dir: string;
let evil: string;

test.beforeAll(() => {
    resetUserData();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-drop-'));
    evil = path.join(dir, 'evil.html');
    fs.writeFileSync(evil, `<!doctype html><title>dropped page</title><p>not the app</p>`);
});

test.afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    resetUserData();
});

/** Every main-frame navigation from here on, by URL. */
function navigations(page: Page): string[] {
    const seen: string[] = [];
    page.on('framenavigated', frame => {
        if (frame === page.mainFrame()) seen.push(frame.url());
    });
    return seen;
}

/** Whether the window still shows the app, and nothing else has loaded in it. */
async function expectStillTheApp(page: Page, seen: string[]): Promise<void> {
    // A navigation is asynchronous; give one that was started the time to land.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- bounded wait to prove absence
    await page.waitForTimeout(1_000);
    expect(seen, 'nothing loaded in the window').toEqual([]);
    // Read from the page rather than through a locator, which waits on the navigation that
    // will-navigate cancelled and never sees it end.
    expect(await page.evaluate(selector => !!document.querySelector(selector), sel.addConnectionButton),
        'the app is still on screen').toBe(true);
}

test('a dropped .html file does not navigate the window', async ({ appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    const seen = navigations(appPage);
    await appPage.evaluate(() => {
        const w = window as unknown as { dragsSeen: number };
        w.dragsSeen = 0;
        window.addEventListener('dragover', () => w.dragsSeen++);
    });

    // On the connections page, which has no drop target.
    const box = await appPage.locator(sel.addConnectionButton).boundingBox();
    const x = Math.round(box!.x + box!.width / 2);
    const y = Math.round(box!.y + box!.height / 2);
    const cdp = await appPage.context().newCDPSession(appPage);
    // Copy | Link | Move, as a file manager offers a file; and the file's URL, as it carries one.
    const data = {
        items: [{ mimeType: 'text/uri-list', data: pathToFileURL(evil).href }],
        files: [evil],
        dragOperationsMask: 1 | 2 | 16,
    };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
        await cdp.send('Input.dispatchDragEvent', { type, x, y, data });
    }

    await expectStillTheApp(appPage, seen);
    expect(await appPage.evaluate(() => (window as unknown as { dragsSeen: number }).dragsSeen),
        'the drag reached the page').toBeGreaterThan(0);
});

test('a file: URL outside the bundle is not loaded in the window', async ({ appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    const seen = navigations(appPage);

    // What injected markup or a stray link could do; only will-navigate stands in its way.
    await appPage.evaluate(url => { window.location.href = url; }, pathToFileURL(evil).href);

    await expectStillTheApp(appPage, seen);
});

// A frame in the page has no preload, and the caller check refuses its IPC, but it still must not
// show a page from the disk beside the app: will-frame-navigate refuses it (window.ts). Both ways
// in: a frame made straight at the file, and one sent there after it loaded.
test('a frame in the page cannot load a file outside the bundle', async ({ appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    await appPage.evaluate(url => {
        const direct = document.createElement('iframe');
        direct.src = url;
        document.body.append(direct);
        const moved = document.createElement('iframe');
        document.body.append(moved);
        moved.contentWindow!.location.href = url;
    }, pathToFileURL(evil).href);

    // eslint-disable-next-line playwright/no-wait-for-timeout -- bounded wait to prove absence
    await appPage.waitForTimeout(1_500);
    const frames = appPage.frames().filter(frame => frame !== appPage.mainFrame());
    expect(frames, 'both frames are in the page').toHaveLength(2);
    for (const frame of frames) {
        expect.soft(frame.url()).not.toContain('evil.html');
    }
});
