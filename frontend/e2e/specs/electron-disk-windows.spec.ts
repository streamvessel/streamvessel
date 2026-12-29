import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { makeCloudPlaceholders, openExclusively, removeCloudPlaceholders, reparseReading } from '../helpers/cloud-placeholders';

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

type Listed = { name: string; kind: string; link?: boolean }[];

/** What the disk process lists for a folder under Home, through the page's own bridge. */
function listHome(page: Page, folder: string): Promise<Listed> {
    return page.evaluate(async folder => {
        const disk = (window as unknown as { electronAPI: { disk: {
            call(id: string, op: string, args: unknown): Promise<{ entries: Listed }>;
        } } }).electronAPI.disk;
        const page = await disk.call(crypto.randomUUID(), 'page.open', { rootId: 'home', path: folder });
        return page.entries.map(({ name, kind, link }) => ({ name, kind, link }));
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
