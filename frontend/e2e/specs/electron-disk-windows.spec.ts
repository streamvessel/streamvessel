import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { execFileSync, spawnSync } from 'node:child_process';
import { makeCloudPlaceholders, openExclusively, removeCloudPlaceholders, reparseReading } from '../helpers/cloud-placeholders';
import { VIEWS } from '../helpers/explorer-views';
import { openThisPcFromConnections, openThisPcPlace, openThisPcStartingView, setShowHiddenItems } from '../helpers/this-pc';
import { sel } from '../helpers/selectors';

/**
 * This PC on Windows, the platform it ships for (build-windows, disk only: no server). Two
 * questions the switch waited on, answered on the runner:
 *
 * - **OneDrive placeholders.** Files On-Demand keeps a folder or file that is not on the disk yet as
 *   a Cloud Files placeholder, a reparse point. The walk never enters a link; is a placeholder
 *   folder one? Made here through the API OneDrive uses (`cloud-placeholders.ts`).
 * - **Aborted reads.** A `<video>` that seeks drops the Range response it was reading; does the
 *   file stay open behind it? Asked of Windows itself: a file nobody holds opens with no sharing.
 *
 * Home is a temporary folder, as in electron-disk.spec.ts, and the disk is served for
 * `SV_DISK_FOR_TESTS=1`, which a packaged app never reads.
 */

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'viewer');
/** `STALLED_BODY_MS` in electron/main/disk/read-stream.ts, and some room. */
const STALLED_BOUND_MS = 30_000 + 15_000;

let home: string;

test.use({ appEnv: { SV_DISK_FOR_TESTS: '1' } });
// eslint-disable-next-line playwright/no-skipped-test -- the platform This PC ships for; build-windows runs it
test.skip(process.platform !== 'win32', 'Windows only: build-windows runs it.');

test.beforeAll(() => {
    resetUserData();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-disk-win-'));
});

test.afterAll(() => {
    removeCloudPlaceholders(path.join(home, 'cloud'));
    fs.rmSync(home, { recursive: true, force: true });
    resetUserData();
});

async function useTempHome(electronApp: ElectronApplication): Promise<void> {
    await electronApp.evaluate(({ app }, dir) => app.setPath('home', dir), home);
}

type Listed = { name: string; kind: string; link?: boolean; hidden?: boolean }[];

/** What the disk process lists for a folder under Home, through the page's own bridge. */
function listHome(page: Page, folder: string): Promise<Listed> {
    return page.evaluate(async folder => {
        const disk = (window as unknown as { electronAPI: { disk: {
            call(id: string, op: string, args: unknown): Promise<{ entries: Listed }>;
        } } }).electronAPI.disk;
        const page = await disk.call(crypto.randomUUID(), 'page.open', { rootId: 'home', path: folder });
        return page.entries.map(({ name, kind, link, hidden }) => ({ name, kind, link, hidden }));
    }, folder);
}

test('a OneDrive placeholder folder is listed as a folder, and a junction as a link', async ({ electronApp, appPage }, testInfo) => {
    await useTempHome(electronApp);
    const root = path.join(home, 'cloud');
    fs.mkdirSync(root);
    makeCloudPlaceholders(root, 'Online only', 'remote.txt');
    fs.mkdirSync(path.join(home, 'real'));
    fs.symlinkSync(path.join(home, 'real'), path.join(root, 'junction'), 'junction');

    // For the record: what Windows and Node, in this test's own process, say of each entry.
    const readings = fs.readdirSync(root, { withFileTypes: true }).map(dirent => {
        const full = path.join(root, dirent.name);
        return {
            name: dirent.name,
            direntIsLink: dirent.isSymbolicLink(),
            direntIsDirectory: dirent.isDirectory(),
            lstatIsLink: fs.lstatSync(full).isSymbolicLink(),
            reparse: reparseReading(full),
        };
    });
    await testInfo.attach('placeholder-readings.json', { body: JSON.stringify(readings, null, 2), contentType: 'application/json' });
    console.log('[placeholders]', JSON.stringify(readings, null, 2));

    const listed = await listHome(appPage, 'cloud/');
    console.log('[placeholders] the disk process lists', JSON.stringify(listed));
    const byName = Object.fromEntries(listed.map(entry => [entry.name, entry]));
    expect(byName['Online only'], 'a placeholder folder: a folder the walk enters').toEqual({ name: 'Online only', kind: 'folder', link: undefined });
    expect.soft(byName['remote.txt']).toMatchObject({ kind: 'file', link: undefined });
    expect(byName['junction'], 'a junction stays a link the walk passes by').toMatchObject({ kind: 'folder', link: true });

    // Its content lists too, without a provider to fetch from: nothing was read.
    const inside = await listHome(appPage, 'cloud/Online only/');
    expect(inside.map(entry => entry.name)).toEqual(['remote.txt']);
});

/** Waits until Windows opens `file` with no sharing, which it refuses while any handle is open. Answers how long it took. */
async function freedWithin(file: string, limitMs: number): Promise<number | null> {
    const started = Date.now();
    while (Date.now() - started < limitMs) {
        if (openExclusively(file)) return Date.now() - started;
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    return null;
}

/** For each file under Home: whether it was let go of within 5 s, and if not, when, up to the bound. */
async function handleReadings(names: string[]): Promise<Record<string, { freedQuickly: boolean; freedAfterMs: number | null }>> {
    const readings: Record<string, { freedQuickly: boolean; freedAfterMs: number | null }> = {};
    for (const name of names) {
        const quick = await freedWithin(path.join(home, name), 5_000);
        const after = quick ?? await freedWithin(path.join(home, name), STALLED_BOUND_MS);
        readings[name] = { freedQuickly: quick !== null, freedAfterMs: quick ?? (after === null ? null : after + 5_000) };
    }
    return readings;
}

test('a read the page abandons leaves no handle open on the file', async ({ electronApp, appPage }, testInfo) => {
    test.setTimeout(180_000);
    await useTempHome(electronApp);
    const big = Buffer.alloc(64 * 1024 * 1024, 7);
    for (const name of ['aborted.bin', 'dropped.bin']) fs.writeFileSync(path.join(home, name), big);
    fs.copyFileSync(path.join(FIXTURES, 'landscape-16x9.webm'), path.join(home, 'clip.webm'));

    await appPage.evaluate(async () => {
        const disk = (window as unknown as { electronAPI: { disk: {
            token(rootId: string, relPath: string, lifetime: 'fetch' | 'viewer'): Promise<string>;
        } } }).electronAPI.disk;
        // A seek's shape: a Range read from a point, a chunk taken, the rest abandoned with an abort.
        for (let i = 0; i < 8; i++) {
            const url = await disk.token('home', 'aborted.bin', 'viewer');
            const abort = new AbortController();
            const response = await fetch(url, { headers: { Range: `bytes=${i * 1_000_000}-` }, signal: abort.signal });
            await response.body!.getReader().read();
            abort.abort();
        }
        // Answered and then let go of with no abort and no cancel, as a page that loses interest might.
        for (let i = 0; i < 8; i++) {
            const url = await disk.token('home', 'dropped.bin', 'viewer');
            await fetch(url, { headers: { Range: `bytes=${i * 1_000_000}-` } });
        }
    });

    // A real <video>, in the framed media viewer the app uses for This PC, seeking and then gone.
    const seeks = await appPage.evaluate(async () => {
        const disk = (window as unknown as { electronAPI: { disk: {
            token(rootId: string, relPath: string, lifetime: 'fetch' | 'viewer'): Promise<string>;
        } } }).electronAPI.disk;
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.src = 'sv-viewer://pdf/assets/media-viewer/media.html';
        const heard: string[] = [];
        const next = (event: string) => new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`no ${event} from the media frame`)), 20_000);
            const listener = (message: MessageEvent) => {
                if (message.source !== frame.contentWindow) return;
                const data = message.data as Record<string, unknown>;
                heard.push(String(data['event'] ?? data['type']));
                if (data['type'] === event || data['event'] === event) {
                    clearTimeout(timer);
                    window.removeEventListener('message', listener);
                    resolve();
                }
            };
            // Security: `listener` keeps only the probed frame's own messages (message.source).
            window.addEventListener('message', listener); // nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation
        });
        // Security: a probe of our own sandboxed page, whose origin is opaque.
        const post = (message: unknown) => frame.contentWindow!.postMessage(message, '*'); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
        const ready = next('ready');
        document.body.append(frame);
        await ready;
        const loaded = next('loadedmetadata');
        post({ type: 'load', url: await disk.token('home', 'clip.webm', 'viewer') });
        await loaded;
        for (const time of [1.5, 0.2, 2.5, 0.8, 3.1]) post({ type: 'seek', time });
        await new Promise(resolve => setTimeout(resolve, 500));
        frame.remove();
        return heard;
    });
    console.log('[aborted reads] the media frame reported', seeks.join(' '));

    const readings = await handleReadings(['aborted.bin', 'dropped.bin', 'clip.webm']);
    console.log('[aborted reads]', JSON.stringify(readings));
    await testInfo.attach('handle-readings.json', { body: JSON.stringify(readings, null, 2), contentType: 'application/json' });

    // An aborted read, and a seek, are let go of at once; one let go of with no cancel at all is
    // held no longer than the disk process's stalled-body bound.
    expect.soft(readings['aborted.bin'].freedQuickly, 'an aborted Range read closes its file at once').toBe(true);
    expect.soft(readings['clip.webm'].freedQuickly, 'a video that seeked and went closes its file at once').toBe(true);
    for (const [name, reading] of Object.entries(readings)) {
        expect(reading.freedAfterMs, `${name}: no handle outlives the stalled-body bound`).not.toBeNull();
    }
});

/** Windows' own `attrib`, as a user or a program would set the attribute. */
function attrib(flags: string, target: string): void {
    execFileSync('attrib', [flags, target], { windowsHide: true });
}

/** How long, in ms, the call the disk process makes for a folder's attributes takes, run here as it runs it. */
function timedAttributeRead(folder: string): number {
    const started = performance.now();
    // spawnSync, not execFileSync: `dir` exits 1 where it finds nothing, which is no failure.
    spawnSync('cmd.exe', ['/d', '/u', '/v:off', '/c', `dir /a:h /b "${folder}" & dir /a:s /b "${folder}"`],
        { windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return performance.now() - started;
}

// Node's readdir cannot see the hidden attribute: the disk process asks `cmd` once per folder
// (electron/main/disk/disk-hidden.ts). AppData is the folder this is for.
test('what Windows marks hidden or system is left out until Show hidden items', async ({ electronApp, appPage }, testInfo) => {
    await useTempHome(electronApp);
    const shown = path.join(home, 'Shown');
    fs.mkdirSync(shown);
    fs.mkdirSync(path.join(home, 'AppData'));
    attrib('+h', path.join(home, 'AppData'));
    fs.writeFileSync(path.join(home, 'system-file.dat'), 'x');
    attrib('+s', path.join(home, 'system-file.dat'));
    // A name in another script comes back through cmd's UTF-16 output as it is on disk.
    fs.mkdirSync(path.join(home, 'Заметки'));
    attrib('+h', path.join(home, 'Заметки'));
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]');
    // A folder of many entries, to measure the attribute read where it costs most.
    const many = path.join(home, 'many');
    fs.mkdirSync(many);
    for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(many, `f${i}.txt`), '');
    // f1.txt, f10.txt … f1999.txt (1111 files, one call): NTFS lists names in order, so the
    // first page holds some of them.
    attrib('+h', path.join(many, 'f1*.txt'));

    const listed = await listHome(appPage, '');
    const hidden = Object.fromEntries(listed.map(entry => [entry.name, !!entry.hidden]));
    expect.soft(hidden['Shown']).toBe(false);
    expect.soft(hidden['AppData']).toBe(true);
    expect.soft(hidden['system-file.dat']).toBe(true);
    expect.soft(hidden['Заметки']).toBe(true);
    expect.soft(hidden['.gitconfig']).toBe(true);

    // The cost, for the record and held to a bound: one `cmd` per folder listed.
    const readMs = [0, 1, 2].map(() => timedAttributeRead(many));
    const started = Date.now();
    const manyListed = await listHome(appPage, 'many');
    const listMs = Date.now() - started;
    const timing = { attributeReadMs: readMs.map(Math.round), firstPageMs: listMs, entries: manyListed.length };
    await testInfo.attach('hidden-attribute-timing.json', { body: JSON.stringify(timing, null, 2), contentType: 'application/json' });
    console.log('[hidden attribute]', JSON.stringify(timing));
    const ones = manyListed.filter(entry => entry.name.startsWith('f1'));
    expect.soft(ones.length, 'some hidden files on the first page').toBeGreaterThan(0);
    expect.soft(ones.every(entry => entry.hidden), 'each of them marked hidden').toBe(true);
    expect.soft(manyListed.some(entry => !entry.name.startsWith('f1') && entry.hidden), 'and no other').toBe(false);
    expect.soft(Math.min(...readMs), 'one attribute read').toBeLessThan(1000);
    expect.soft(listMs, 'the first page of 3000 entries').toBeLessThan(3000);

    await appPage.reload();
    await openThisPcFromConnections(appPage);
    const view = VIEWS[1];
    await view.activate(appPage);
    await expect(appPage.locator(view.nameCell('Shown'))).toBeVisible({ timeout: 20_000 });
    await expect(appPage.locator(view.nameCell('AppData'))).toHaveCount(0);
    await expect(appPage.locator(view.nameCell('Заметки'))).toHaveCount(0);

    await setShowHiddenItems(appPage, true);
    await expect(appPage.locator(view.nameCell('AppData'))).toBeVisible({ timeout: 20_000 });
    await expect(appPage.locator(view.nameCell('Заметки'))).toBeVisible();
    await expect(appPage.locator(view.nameCell('system-file.dat'))).toBeVisible();

    await setShowHiddenItems(appPage, false);
    await expect(appPage.locator(view.nameCell('AppData'))).toHaveCount(0);
});

// As File Explorer opens This PC: the drives under the folders, each with its free space, read by
// `statfs` in the disk process one drive at a time. The runner's system drive is C:.
test('This PC opens on its folders and drives, each drive with its free space', async ({ electronApp, appPage }) => {
    await useTempHome(electronApp);
    await appPage.reload();
    await openThisPcStartingView(appPage);
    const drive = appPage.getByTestId('this-pc-drives').locator(`${sel.thisPcPlace}[data-root-id="drive-c"]`);
    await expect(drive).toContainText('Drive C:', { timeout: 20_000 });
    await expect(drive.locator(sel.thisPcDriveSpace)).toHaveText(/^[\d.]+ [kMGT]?B free of [\d.]+ [kMGT]?B$/, { timeout: 20_000 });
    await expect.soft(appPage.getByTestId('this-pc-folders').locator(`${sel.thisPcPlace}[data-root-id="home"]`)).toHaveText('Home');

    // The space comes from the disk process, by drive id: the page names no path.
    const [space] = await appPage.evaluate(() => (window as unknown as { electronAPI: { disk: {
        call(id: string, op: string, args: unknown): Promise<({ free: number; total: number } | null)[]>;
    } } }).electronAPI.disk.call(crypto.randomUUID(), 'space', { rootIds: ['drive-c'] }));
    expect.soft(space && space.total > 0 && space.free <= space.total).toBe(true);

    await openThisPcPlace(appPage, 'drive-c');
    const view = VIEWS[1];
    await view.activate(appPage);
    await expect(appPage.locator(view.nameCell('Windows'))).toBeVisible({ timeout: 20_000 });
});
