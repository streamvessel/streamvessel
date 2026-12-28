import fs from 'node:fs';
import path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { test, expect, resetUserData, USER_DATA_DIR } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';

/**
 * A crashed renderer comes back by itself, and the main process says why in its log file.
 * A rejection in the main process is logged, without the blocking box an exception raises.
 * Past three crashes in a minute the app asks rather than reloading forever; the native box is
 * stubbed here to answer, since nothing can click it.
 */

const LOG = path.join(USER_DATA_DIR, 'logs', 'main.log');

function crashRenderer(app: ElectronApplication): Promise<void> {
    return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
}

/**
 * Whether the window shows the app again. Asked through the main process: Playwright's page
 * dies with the renderer it was attached to and does not follow the reload.
 */
async function expectBack(app: ElectronApplication, message: string): Promise<void> {
    const shown = () => app.evaluate(({ BrowserWindow }, selector) => {
        const contents = BrowserWindow.getAllWindows()[0]?.webContents;
        if (!contents || contents.isCrashed() || contents.isLoading()) return false;
        // Bounded: asked between the crash and the reload, it never settles.
        return Promise.race([
            contents.executeJavaScript(`!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false),
            new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1_000)),
        ]);
    }, sel.addConnectionButton);
    await expect.poll(shown, { message, timeout: 20_000 }).toBe(true);
}

test.beforeAll(() => {
    resetUserData();
});

test.afterAll(() => {
    resetUserData();
});

test('a crashed renderer reloads, and the crash is in userData/logs/main.log', async ({ electronApp, appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });

    await crashRenderer(electronApp);

    await expectBack(electronApp, 'the app came back');
    await expect.poll(() => fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf-8') : '', { message: 'the crash is logged' })
        .toMatch(/\[renderer\] process gone: (killed|crashed)/);
});

test('past three crashes in a minute it asks, and quits when told to', async ({ electronApp, appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    await electronApp.evaluate(({ dialog }) => {
        // Quit: only the answer to that box quits the app.
        dialog.showMessageBox = (() => Promise.resolve({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });

    for (let i = 0; i < 3; i++) {
        await crashRenderer(electronApp);
        await expectBack(electronApp, `reload ${i + 1}`);
    }
    const closed = electronApp.waitForEvent('close');
    await crashRenderer(electronApp);
    await closed;
});

test('an unhandled rejection in the main process is logged, and raises no blocking box', async ({ electronApp, appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    await electronApp.evaluate(({ dialog }) => {
        const box = globalThis as unknown as { svErrorBox?: string };
        dialog.showErrorBox = (_title, content) => { box.svErrorBox = content; };
        void Promise.reject(new Error('rejection probe'));
    });

    await expect.poll(() => fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf-8') : '', { message: 'the rejection is logged' })
        .toMatch(/Unhandled rejection.*rejection probe/s);
    // A modal box here would stop the main process, and every sync IPC call with it.
    expect(await electronApp.evaluate(() => (globalThis as unknown as { svErrorBox?: string }).svErrorBox)).toBeUndefined();
});
