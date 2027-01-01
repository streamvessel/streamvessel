import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firstWindow } from '../fixtures/electron-app';
import { MINISTACK_SECRET_KEY } from '../fixtures/ministack';
import { expectViewerFramesIsolated } from '../helpers/framed-viewers';
import { rowByName, sel } from '../helpers/selectors';
import { clickSave, fillConnectionForm, openNewConnectionDialog, validMinistackValues } from '../helpers/connection-dialog';
import { serveFeed } from './feed';
import { APP_DEPENDENCIES, APP_VERSION, PRODUCT_NAME, WEB_DEPENDENCIES, asarModules } from './windows';

/**
 * The macOS app, from the dmg a user downloads: its signature, both architectures, the store under a
 * Keychain key, the viewer frames, and a newer version offered as a download rather than installed
 * (electron/README.md, "Packaging (macOS)").
 *
 * What a runner cannot show is Gatekeeper's refusal of a downloaded copy, since nothing here carries
 * the quarantine mark. The app's data goes under the temp folder; its key stays in the login Keychain.
 */

const DMG = process.env['SV_SMOKE_DMG'] ?? '';
const NEXT_VERSION = '999.0.0';
const CONNECTION = 'macos connection';

// The real path: macOS' temp folder is reached through a symbolic link.
const WORK = path.join(fs.realpathSync.native(os.tmpdir()), 'sv-dmg-smoke');
const APP = path.join(WORK, `${PRODUCT_NAME}.app`);
const EXECUTABLE = path.join(APP, 'Contents', 'MacOS', PRODUCT_NAME);
const RESOURCES = path.join(APP, 'Contents', 'Resources');
const USER_DATA = path.join(WORK, 'user-data');

let output: string[] = [];
/** The profile of the last launch, whose log a failed test shows. */
let profile = USER_DATA;

async function launch(userData = USER_DATA, ...flags: string[]): Promise<ElectronApplication> {
    profile = userData;
    const app = await electron.launch({ executablePath: EXECUTABLE, args: [`--user-data-dir=${userData}`, ...flags], timeout: 60_000 });
    app.process().stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    app.process().stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    return app;
}

test.describe.serial('the macOS app', () => {
    test.beforeAll(() => {
        fs.rmSync(WORK, { recursive: true, force: true });
        fs.mkdirSync(WORK, { recursive: true });
        const mount = path.join(WORK, 'dmg');
        execFileSync('hdiutil', ['attach', DMG, '-nobrowse', '-readonly', '-mountpoint', mount]);
        try {
            // ditto keeps the bundle's links and signature as Finder's copy does.
            execFileSync('ditto', [path.join(mount, `${PRODUCT_NAME}.app`), APP]);
        } finally {
            execFileSync('hdiutil', ['detach', mount, '-force']);
        }
    });

    test.beforeEach(() => {
        output = [];
    });

    test.afterEach(async ({}, testInfo) => {
        if (testInfo.status !== testInfo.expectedStatus) {
            const file = path.join(profile, 'logs', 'main.log');
            const log = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : `${file} does not exist`;
            await testInfo.attach('main process output', { body: output.join(''), contentType: 'text/plain' });
            await testInfo.attach('main.log', { body: log, contentType: 'text/plain' });
            console.log(`--- main process output ---\n${output.join('')}\n--- main.log ---\n${log}`);
        }
    });

    test('is signed whole, runs on both architectures, and carries its licences', () => {
        // Apple silicon refuses to start a bundle whose signature does not hold.
        execFileSync('codesign', ['--verify', '--deep', '--strict', APP], { stdio: 'pipe' });
        const archs = execFileSync('lipo', ['-archs', EXECUTABLE], { encoding: 'utf-8' }).trim().split(' ').sort();
        expect.soft(archs).toEqual(['arm64', 'x86_64']);
        for (const name of ['LICENSE', 'LICENSE_ENTERPRISE', 'NOTICE', 'icon.icns']) {
            expect.soft(fs.existsSync(path.join(RESOURCES, name)), name).toBe(true);
        }
        const modules = asarModules(path.join(RESOURCES, 'app.asar'));
        expect.soft(modules, 'the main process dependencies are packed').toEqual(expect.arrayContaining(APP_DEPENDENCIES));
        expect.soft(modules.filter(m => WEB_DEPENDENCIES.includes(m)), 'web app dependencies in app.asar').toEqual([]);
    });

    test('stores a connection encrypted, and reads it back after a restart', async () => {
        test.setTimeout(120_000);
        const app = await launch();
        try {
            const facts = await app.evaluate(({ app: a }) => ({ version: a.getVersion(), packaged: a.isPackaged }));
            expect(facts).toEqual({ version: APP_VERSION, packaged: true });
            const page = await firstWindow(app);
            await openNewConnectionDialog(page, 'other');
            await fillConnectionForm(page, validMinistackValues({ name: CONNECTION }));
            await clickSave(page);
            await expect(page.locator(rowByName(CONNECTION))).toBeVisible();
        } finally {
            await app.close();
        }

        const store = fs.readFileSync(path.join(USER_DATA, 'storage.json'), 'utf-8');
        expect(store.length, 'storage.json is written').toBeGreaterThan(0);
        expect.soft(store, 'the secret key is not on disk in the clear').not.toContain(MINISTACK_SECRET_KEY);
        expect.soft(store, 'nor is the connection name').not.toContain(CONNECTION);

        const again = await launch();
        try {
            await expect((await firstWindow(again)).locator(rowByName(CONNECTION))).toBeVisible({ timeout: 30_000 });
        } finally {
            await again.close();
        }
    });

    test('draws images and media in sandboxed frames of their own process', async () => {
        test.setTimeout(120_000);
        const app = await launch();
        try {
            await expectViewerFramesIsolated(app, await firstWindow(app));
        } finally {
            await app.close();
        }
    });

    test('offers a newer version as a download, and installs nothing', async () => {
        test.setTimeout(120_000);
        const feedDir = path.join(WORK, 'feed');
        fs.mkdirSync(feedDir, { recursive: true });
        // No such file is served: a download the app started by itself would fail and say so.
        fs.writeFileSync(path.join(feedDir, 'latest-mac.yml'), [
            `version: ${NEXT_VERSION}`,
            'files:',
            `  - url: Stream-Vessel-macOS-${NEXT_VERSION}.dmg`,
            '    sha512: unused',
            '    size: 1',
            "releaseDate: '2020-01-01T00:00:00.000Z'",
            '',
        ].join('\n'));
        const feed = await serveFeed(feedDir);
        fs.writeFileSync(path.join(RESOURCES, 'app-update.yml'), `provider: generic\nurl: ${feed.url}\n`);
        // The seal covers app-update.yml, so the bundle is signed again as the build signs it. That
        // makes it another app to the Keychain, which would ask: this launch takes a mock one, and
        // a store of its own.
        execFileSync('codesign', ['--force', '--sign', '-', APP], { stdio: 'pipe' });
        const app = await launch(`${USER_DATA}-update`, '--use-mock-keychain');
        try {
            const page = await firstWindow(app);
            await expect(page.locator(sel.extUpdateVersion)).toContainText(NEXT_VERSION, { timeout: 60_000 });
            await expect(page.locator(sel.extUpdateApply)).toHaveText('Download');

            await app.evaluate(({ shell }) => {
                const opened: string[] = [];
                (globalThis as unknown as { opened: string[] }).opened = opened;
                shell.openExternal = async url => { opened.push(url); };
            });
            await page.locator(sel.extUpdateApply).click();
            await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
                .toEqual(['https://github.com/streamvessel/streamvessel/releases/latest']);
            await expect(page.locator(sel.extUpdateToastText), 'no failed download is reported').toHaveCount(0);
        } finally {
            await app.close();
            await feed.close();
        }
    });
});
