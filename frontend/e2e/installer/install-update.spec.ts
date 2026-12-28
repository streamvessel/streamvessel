import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firstWindow } from '../fixtures/electron-app';
import { expectViewerFramesIsolated } from '../helpers/framed-viewers';
import { MINISTACK_SECRET_KEY } from '../fixtures/ministack';
import { rowByName, sel } from '../helpers/selectors';
import { clickSave, fillConnectionForm, openNewConnectionDialog, validMinistackValues } from '../helpers/connection-dialog';
import {
    APP_DEPENDENCIES, APP_VERSION, EXE, PACKAGE_NAME, PRODUCT_NAME, WEB_DEPENDENCIES, asarModules,
    installSilently, isAppRunning, shellFolder, shortcutTarget, startUninstall, stopApp,
    uninstallEntry,
} from './windows';
import { serveFeed } from './feed';

/**
 * The installed desktop app, end to end on a real Windows: the NSIS installer run silently into a
 * directory of our choosing, its shortcuts and its uninstall entry, the installed exe (not
 * `electron .`) storing a connection through DPAPI, the single-instance lock, an update to the
 * next version from a loopback feed that restarts into it, and an uninstall that keeps the data a
 * reinstall then finds.
 *
 * It installs the real app for the current user and leaves its data behind, so it runs only on
 * a throwaway machine: global-setup.ts refuses anywhere else. The update half needs a second
 * installer of a higher version and that build's latest.yml, in SV_SMOKE_NEXT_DIR.
 *
 * What a runner cannot show is listed in electron/README.md, "Releasing". The "updated to vX" toast
 * is among it: the app the installer relaunches is not ours to drive, and shows the toast before
 * we could attach (post-update.test.ts covers the decision).
 */

const INSTALLER = process.env['SV_SMOKE_INSTALLER'] ?? '';
const NEXT_DIR = process.env['SV_SMOKE_NEXT_DIR'] ?? '';
const NEXT_VERSION = process.env['SV_SMOKE_NEXT_VERSION'] ?? '';

// Long form: a runner's TEMP is 8.3 (RUNNER~1), and NSIS matches running processes on $INSTDIR.
const INSTALL_DIR = path.join(fs.realpathSync.native(os.tmpdir()), 'sv-installer-smoke', 'app');
const INSTALLED_EXE = path.join(INSTALL_DIR, EXE);
const CONNECTION = 'installed app connection';

// A launch after an install or an update has waited half a minute for the store on a CI machine. The
// window no longer waits for it, so the first thing read from the store gets the time instead.
const STORE_READ = { timeout: 30_000 };

// The main process's output, electron-updater's log among it, attached to a failed test.
let output: string[] = [];

/** The app's own log: it holds the start of each launch, which is over before `output` is listening, and the copy an update started. */
function mainLog(): string {
    const file = path.join(shellFolder('ApplicationData'), PACKAGE_NAME, 'logs', 'main.log');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : `${file} does not exist`;
}

async function launchInstalled(): Promise<ElectronApplication> {
    const app = await electron.launch({ executablePath: INSTALLED_EXE, args: [] });
    app.process().stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    app.process().stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    return app;
}

/** Points the installed app's update feed at `url`. electron-updater reads this file on each check. */
function redirectFeed(url: string): void {
    const file = path.join(INSTALL_DIR, 'resources', 'app-update.yml');
    const cacheDir = /^updaterCacheDirName:.*$/m.exec(fs.readFileSync(file, 'utf-8'))?.[0] ?? '';
    fs.writeFileSync(file, `provider: generic\nurl: ${url}\n${cacheDir}\n`);
}

let userData = '';

test.describe.serial('the installed desktop app', () => {
    test.beforeEach(() => {
        output = [];
    });

    test.afterEach(async ({}, testInfo) => {
        if (testInfo.status !== testInfo.expectedStatus) {
            await testInfo.attach('main process output', { body: output.join(''), contentType: 'text/plain' });
            console.log(`--- main process output ---\n${output.join('')}`);
            const log = mainLog();
            await testInfo.attach('main.log', { body: log, contentType: 'text/plain' });
            console.log(`--- main.log ---\n${log}`);
        }
    });

    // On a pass too: a slow start that STORE_READ let through still shows here.
    test.afterAll(() => {
        const lines = mainLog().split(/\r?\n/).filter(line => /\[startup\]|\[app\] .* started$/.test(line));
        console.log(`--- startup timings, every launch in order ---\n${lines.join('\n') || 'none in main.log'}`);
    });

    test('installs silently, per user, into a changed directory, with both shortcuts', async () => {
        test.setTimeout(120_000);
        installSilently(INSTALLER, INSTALL_DIR);

        expect(fs.existsSync(INSTALLED_EXE), `${INSTALLED_EXE} exists`).toBe(true);
        const installed = uninstallEntry();
        expect(installed, 'an uninstall entry under HKCU').not.toBeNull();
        expect.soft(installed!.DisplayVersion).toBe(APP_VERSION);
        expect.soft(installed!.InstallLocation, 'InstallLocation').toBe(INSTALL_DIR);
        expect.soft(installed!.QuietUninstallString).toContain('/S');

        // Packed from the project root, the asar carried the web app's node_modules (429 MB).
        const modules = asarModules(path.join(INSTALL_DIR, 'resources', 'app.asar'));
        expect.soft(modules, 'the main process dependencies are packed').toEqual(expect.arrayContaining(APP_DEPENDENCIES));
        expect.soft(modules.filter(m => WEB_DEPENDENCIES.includes(m)), 'web app dependencies in app.asar').toEqual([]);

        for (const folder of ['Desktop', 'Programs'] as const) {
            const lnk = path.join(shellFolder(folder), `${PRODUCT_NAME}.lnk`);
            expect.soft(fs.existsSync(lnk), `${folder} shortcut`).toBe(true);
            expect.soft(fs.realpathSync.native(shortcutTarget(lnk)), `${folder} shortcut target`).toBe(INSTALLED_EXE);
        }
    });

    test('the installed app stores a connection encrypted, and reads it back after a restart', async () => {
        test.setTimeout(120_000);
        const app = await launchInstalled();
        try {
            expect(await app.evaluate(({ app: a }) => a.getVersion())).toBe(APP_VERSION);
            expect.soft(await app.evaluate(({ app: a }) => a.isPackaged)).toBe(true);
            userData = await app.evaluate(({ app: a }) => a.getPath('userData'));
            expect.soft(userData).toBe(path.join(shellFolder('ApplicationData'), PACKAGE_NAME));

            const page = await firstWindow(app);
            await openNewConnectionDialog(page, 'other');
            await fillConnectionForm(page, validMinistackValues({ name: CONNECTION }));
            await clickSave(page);
            await expect(page.locator(rowByName(CONNECTION))).toBeVisible();
        } finally {
            await app.close();
        }

        // DPAPI: the plaintext fallback main.ts takes when safeStorage is unavailable would fail these.
        const store = fs.readFileSync(path.join(userData, 'storage.json'), 'utf-8');
        expect(store.length, 'storage.json is written').toBeGreaterThan(0);
        expect.soft(store, 'the secret key is not on disk in the clear').not.toContain(MINISTACK_SECRET_KEY);
        expect.soft(store, 'nor is the connection name').not.toContain(CONNECTION);

        const again = await launchInstalled();
        try {
            await expect((await firstWindow(again)).locator(rowByName(CONNECTION))).toBeVisible(STORE_READ);
        } finally {
            await again.close();
        }
    });

    // Spike 1 measured the frames' isolation on an unpackaged Linux build only. Here it is
    // the packaged app, its pages read from app.asar, on this platform.
    test('the installed app draws images and media in sandboxed frames of their own process', async () => {
        test.setTimeout(120_000);
        const app = await launchInstalled();
        try {
            const readings = await expectViewerFramesIsolated(app, await firstWindow(app));
            test.info().annotations.push({ type: 'viewer frame processes', description: JSON.stringify(readings) });
        } finally {
            await app.close();
        }
    });

    test('a second launch hands over to the running app and exits', async () => {
        test.setTimeout(90_000);
        const app = await launchInstalled();
        try {
            await firstWindow(app);
            const second = spawnSync(INSTALLED_EXE, [], { timeout: 30_000 });
            expect(second.error, 'the second instance exited by itself').toBeUndefined();
            expect.soft(second.status).toBe(0);
            expect(app.windows()).toHaveLength(1);
        } finally {
            await app.close();
        }
    });

    test('an update from the feed installs, restarts into the new version, and keeps the data', async () => {
        test.setTimeout(300_000);
        expect(NEXT_VERSION, 'SV_SMOKE_NEXT_VERSION names the build in SV_SMOKE_NEXT_DIR').not.toBe('');
        expect(NEXT_VERSION).not.toBe(APP_VERSION);

        const feed = await serveFeed(NEXT_DIR);
        try {
            redirectFeed(feed.url);
            const app = await launchInstalled();
            const page = await firstWindow(app);
            // The check starts at launch; the banner shows once the installer is downloaded.
            await expect(page.locator(sel.extUpdateVersion)).toContainText(NEXT_VERSION, { timeout: 120_000 });

            // Not app 'close': the app quits, but Node waits for Playwright's inspector to detach
            // before it exits. The installer ends that wait itself, as it would any running copy.
            await page.locator(sel.extUpdateApply).click();

            await expect.poll(() => uninstallEntry()?.DisplayVersion, { timeout: 180_000, message: 'the update installed' })
                .toBe(NEXT_VERSION);
            await expect.poll(() => isAppRunning(), { timeout: 60_000, message: 'the updated app started by itself' })
                .toBe(true);
        } finally {
            await feed.close();
        }

        // Ours to drive from here: stop the copy the installer started and launch it again.
        await stopApp();
        const updated = await launchInstalled();
        try {
            expect(await updated.evaluate(({ app: a }) => a.getVersion())).toBe(NEXT_VERSION);
            const page = await firstWindow(updated);
            await expect(page.locator(rowByName(CONNECTION))).toBeVisible(STORE_READ);
            // post-update.ts clears the stale "available" flag once that version is running.
            await expect.soft(page.locator(sel.extUpdateBanner)).toHaveCount(0);
        } finally {
            await updated.close();
        }
    });

    test('uninstall removes the app but keeps its data, and a reinstall finds the connection', async () => {
        test.setTimeout(180_000);
        startUninstall(uninstallEntry()!);
        await expect.poll(() => uninstallEntry(), { timeout: 60_000, message: 'the uninstall entry is removed' }).toBeNull();
        await expect.poll(() => fs.existsSync(INSTALLED_EXE), { timeout: 30_000 }).toBe(false);
        expect(fs.existsSync(path.join(userData, 'storage.json')), 'storage.json survives the uninstall').toBe(true);

        installSilently(INSTALLER, INSTALL_DIR);
        const app = await launchInstalled();
        try {
            await expect((await firstWindow(app)).locator(rowByName(CONNECTION))).toBeVisible(STORE_READ);
        } finally {
            await app.close();
        }
    });
});
