import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firstWindow } from '../fixtures/electron-app';
import { expectViewerFramesIsolated } from '../helpers/framed-viewers';
import { rowByName, sel } from '../helpers/selectors';
import { clickSave, fillConnectionForm, openNewConnectionDialog, validMinistackValues } from '../helpers/connection-dialog';
import { serveFeed } from './feed';
import { APP_VERSION, PACKAGE_NAME } from './windows';

/**
 * The Linux AppImage, end to end: it starts, carries its desktop entry and icon, and updates
 * itself from a loopback feed to the next version. electron-updater writes the new file over the
 * old one and starts it before the old copy has quit, so the new copy has to wait for the
 * single-instance lock (main.ts) rather than hand its launch to a window that is closing.
 *
 * Both AppImages are built for the feed at SV_SMOKE_FEED_PORT (installer/feed-builder.config.js).
 * They share one profile, through
 * HOME, rather than --user-data-dir: the copy the updater starts is given no flags, so a flag here
 * would hide the lock race.
 */

const APP_ID = PACKAGE_NAME;

const APPIMAGE = process.env['SV_SMOKE_APPIMAGE'] ?? '';
const NEXT_DIR = process.env['SV_SMOKE_NEXT_DIR'] ?? '';
const NEXT_VERSION = process.env['SV_SMOKE_NEXT_VERSION'] ?? '';
const FEED_PORT = Number(process.env['SV_SMOKE_FEED_PORT']);

const WORK = path.join(os.tmpdir(), 'sv-appimage-smoke');
const HOME = path.join(WORK, 'home');
const LOG = path.join(HOME, '.config', APP_ID, 'logs', 'main.log');
const CONNECTION = 'appimage connection';
/** Where a user keeps the download; the update is written over it. */
const APP = path.join(WORK, 'apps', path.basename(APPIMAGE));

let output: string[] = [];

async function launch(appImage: string): Promise<ElectronApplication> {
    const app = await electron.launch({
        executablePath: appImage,
        env: {
            ...process.env,
            HOME,
            XDG_CONFIG_HOME: path.join(HOME, '.config'),
            // Chromium refuses root without --no-sandbox, which the updater's relaunch does not
            // pass; the variable reaches it. A desktop user, and CI, are not root.
            ...(process.getuid?.() === 0 ? { ELECTRON_DISABLE_SANDBOX: '1' } : {}),
        },
        timeout: 60_000,
    });
    app.process().stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    app.process().stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    return app;
}

/** The app's processes, run from the image the AppImage runtime mounted. */
const MOUNTED = `/\\.mount_[^/]+/${APP_ID}( |$)`;

function running(): boolean {
    return spawnSync('pgrep', ['-f', MOUNTED]).status === 0;
}

/** Stops every copy of the app and the runtimes that mounted them. */
function stop(): void {
    spawnSync('pkill', ['-f', MOUNTED]);
    spawnSync('pkill', ['-f', APP]);
}

const logText = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf-8') : '');

test.describe.serial('the Linux AppImage', () => {
    test.beforeAll(() => {
        fs.rmSync(WORK, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(APP), { recursive: true });
        fs.mkdirSync(HOME, { recursive: true });
        fs.copyFileSync(APPIMAGE, APP);
        fs.chmodSync(APP, 0o755);
    });

    test.beforeEach(() => {
        output = [];
    });

    test.afterEach(async ({}, testInfo) => {
        if (testInfo.status !== testInfo.expectedStatus) {
            await testInfo.attach('main process output', { body: output.join(''), contentType: 'text/plain' });
            console.log(`--- main process output ---\n${output.join('')}`);
        }
    });

    test.afterAll(() => {
        stop();
    });

    test('carries a desktop entry and an icon the desktop can match to its window', () => {
        execFileSync(APP, ['--appimage-extract', '*.desktop'], { cwd: WORK });
        execFileSync(APP, ['--appimage-extract', 'usr/share/icons/*'], { cwd: WORK });
        const root = path.join(WORK, 'squashfs-root');
        const entry = fs.readFileSync(path.join(root, `${APP_ID}.desktop`), 'utf-8');
        expect.soft(entry).toContain('Name=Stream Vessel Community');
        expect.soft(entry, 'linked to the window through desktopName').toContain(`StartupWMClass=${APP_ID}`);
        expect.soft(entry).toContain(`Icon=${APP_ID}`);
        for (const size of [16, 32, 48, 64, 128, 256]) {
            expect.soft(fs.existsSync(path.join(root, `usr/share/icons/hicolor/${size}x${size}/apps/${APP_ID}.png`)), `${size} px icon`)
                .toBe(true);
        }
    });

    test('starts as an AppImage and stores a connection', async () => {
        test.setTimeout(120_000);
        const app = await launch(APP);
        try {
            const facts = await app.evaluate(({ app: a }) => ({ version: a.getVersion(), packaged: a.isPackaged, appImage: process.env['APPIMAGE'] }));
            expect(facts).toEqual({ version: APP_VERSION, packaged: true, appImage: APP });

            const page = await firstWindow(app);
            await openNewConnectionDialog(page, 'other');
            await fillConnectionForm(page, validMinistackValues({ name: CONNECTION }));
            await clickSave(page);
            await expect(page.locator(rowByName(CONNECTION))).toBeVisible();
        } finally {
            await app.close();
        }
    });

    // Spike 1 measured the frames' isolation on an unpackaged Linux build only. Here it is
    // the packaged app, its pages read from app.asar, on this platform.
    test('the AppImage draws images and media in sandboxed frames of their own process', async () => {
        test.setTimeout(120_000);
        const app = await launch(APP);
        try {
            const readings = await expectViewerFramesIsolated(app, await firstWindow(app));
            test.info().annotations.push({ type: 'viewer frame processes', description: JSON.stringify(readings) });
        } finally {
            await app.close();
        }
    });

    test('updates from the feed, restarts into the new version, and keeps the data', async () => {
        test.setTimeout(300_000);
        expect(NEXT_VERSION, 'SV_SMOKE_NEXT_VERSION names the build in SV_SMOKE_NEXT_DIR').not.toBe('');
        expect(NEXT_VERSION).not.toBe(APP_VERSION);

        const feed = await serveFeed(NEXT_DIR, FEED_PORT);
        try {
            const app = await launch(APP);
            const page = await firstWindow(app);
            // The check starts at launch; the banner shows once the new AppImage is downloaded.
            await expect(page.locator(sel.extUpdateVersion)).toContainText(NEXT_VERSION, { timeout: 120_000 });
            // A slow quit, as on a busy machine: the new copy starts while this one still holds the
            // lock and answers on it. Quitting at once, as here, it lets go before the new copy has
            // even mounted. (A blocked main thread would not do: the new copy takes the lock from a
            // process that does not answer.)
            await app.evaluate(({ app: a }) => a.once('will-quit', event => {
                event.preventDefault();
                setTimeout(() => a.exit(0), 3_000);
            }));
            await page.locator(sel.extUpdateApply).click();
            // Not the old copy's close: the AppImage runtime that Playwright launched outlives the
            // app until the new copy exits, because the new copy inherits open files in its mount.

            // The copy the update started got the lock once the old one let go. Handed off to the
            // closing window instead, it would have quit before writing this line.
            await expect.poll(logText, { timeout: 60_000, message: 'the update started itself' }).toContain(`[app] ${NEXT_VERSION} started`);
        } finally {
            await feed.close();
        }
        await new Promise(resolve => setTimeout(resolve, 5_000));
        expect(running(), 'still running five seconds later').toBe(true);

        // Ours to drive from here: stop the copy the updater started and launch the file again.
        stop();
        await expect.poll(running, { timeout: 15_000 }).toBe(false);
        const updated = await launch(APP);
        try {
            expect(await updated.evaluate(({ app: a }) => a.getVersion()), 'the update was written over the download').toBe(NEXT_VERSION);
            const page = await firstWindow(updated);
            await expect(page.locator(rowByName(CONNECTION))).toBeVisible();
            await expect.soft(page.locator(sel.extUpdateBanner)).toHaveCount(0);
        } finally {
            await updated.close();
        }
    });
});
