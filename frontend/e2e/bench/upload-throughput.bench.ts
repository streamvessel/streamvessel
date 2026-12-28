import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CDPSession, Page, TestInfo } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import { clearBucket, getMinistackS3, listKeys, seedBucket } from '../helpers/s3';
import { openRowMenu } from '../helpers/explorer';
import { pickFiles } from '../helpers/upload';

/**
 * Times a toolbar upload of many small files, from handing the picker its files to the panel
 * offering Close, and checks every object landed.
 *
 * MiniStack answers on loopback in well under a millisecond, which hides the round trips that
 * dominate small files on a real link, so each case also runs with Chrome's network emulation
 * adding a fixed latency to every request the page makes.
 *
 * BENCH_CASES overrides the cases: `files x bytes @ latencyMs`, comma-separated,
 * e.g. `500x10240@0,500x10240@50`.
 *
 * It also times a folder copy within the bucket (Copy, then Paste into another folder), from
 * the Paste to the panel offering Close, with FOLDER_COPY_BENCH_CASES in the same form; `none` skips
 * either group. BENCH_PROFILE=<folder> records a CPU profile of each case
 * there, as a .cpuprofile for Chrome DevTools' Performance panel; a build made with
 * NG_BUILD_MANGLE=0 keeps the function names readable.
 */
type BenchCase = { files: number; bytes: number; latencyMs: number };

const DEFAULT_CASES = '500x10240@0,500x10240@50,5000x1024@0';

const DEFAULT_COPY_CASES = '500x1024@0';

function parseCases(spec: string): BenchCase[] {
    if (spec.trim() === 'none') {
        return [];
    }
    return spec.split(',').map(entry => {
        const match = /^\s*(\d+)x(\d+)@(\d+)\s*$/.exec(entry);
        if (!match) {
            throw new Error(`BENCH_CASES entry "${entry}" is not files x bytes @ latencyMs`);
        }
        return { files: Number(match[1]), bytes: Number(match[2]), latencyMs: Number(match[3]) };
    });
}

function round(value: number, by: number): number {
    return Math.round(value * by) / by;
}

type MainThread = { task: number; script: number; style: number; layout: number };

/** Chrome's own tally of the page's main-thread time: every task, and JavaScript, style and layout within it. */
async function mainThreadSeconds(cdp: CDPSession): Promise<MainThread> {
    const { metrics } = await cdp.send('Performance.getMetrics');
    const read = (name: string) => metrics.find(metric => metric.name === name)?.value ?? 0;
    return {
        task: read('TaskDuration'),
        script: read('ScriptDuration'),
        style: read('RecalcStyleDuration'),
        layout: read('LayoutDuration'),
    };
}

/** Starts a CPU profile when BENCH_PROFILE names a folder; the function returned writes it there. */
async function startProfile(cdp: CDPSession, name: string): Promise<() => Promise<void>> {
    const folder = process.env['BENCH_PROFILE'];
    if (!folder) {
        return async () => {};
    }
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    await cdp.send('Profiler.start');
    return async () => {
        const { profile } = await cdp.send('Profiler.stop');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${name}.cpuprofile`), JSON.stringify(profile));
    };
}

const cases = parseCases(process.env['BENCH_CASES'] ?? DEFAULT_CASES);
const copyCases = parseCases(process.env['FOLDER_COPY_BENCH_CASES'] ?? DEFAULT_COPY_CASES);
const s3 = getMinistackS3();

/** Chrome's network emulation for the page; at 0 it adds nothing, so every case takes one path. */
async function emulating(page: Page, latencyMs: number): Promise<CDPSession> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: latencyMs, downloadThroughput: -1, uploadThroughput: -1,
    });
    await cdp.send('Performance.enable');
    return cdp;
}

/**
 * Times `run` and the main-thread time it costs, which on loopback is what bounds small files:
 * the server is idle most of the run.
 */
async function measure(cdp: CDPSession, name: string, files: number, run: () => Promise<void>) {
    const before = await mainThreadSeconds(cdp);
    const stopProfile = await startProfile(cdp, name);
    const started = Date.now();
    await run();
    const seconds = (Date.now() - started) / 1000;
    const after = await mainThreadSeconds(cdp);
    await stopProfile();
    const spent = (metric: keyof MainThread) => round(after[metric] - before[metric], 100);
    return { seconds, filesPerSecond: round(files / seconds, 10), taskSeconds: spent('task'),
             scriptSeconds: spent('script'), styleSeconds: spent('style'), layoutSeconds: spent('layout') };
}

function report(testInfo: TestInfo, type: string, result: object): void {
    testInfo.annotations.push({ type, description: JSON.stringify(result) });
    console.log(`${type.toUpperCase().replace(/-/g, '_')} ${JSON.stringify(result)}`);
}

test.describe('Upload throughput (extension mode, MiniStack backend)', () => {
    for (const { files, bytes, latencyMs } of cases) {
        test(`${files} files of ${bytes} B at ${latencyMs} ms latency`, async ({ extensionPage, openSeeded }, testInfo) => {
            await clearBucket(s3);
            await openSeeded();
            const cdp = await emulating(extensionPage, latencyMs);
            const content = 'x'.repeat(bytes);
            const names = Array.from({ length: files }, (_, i) => `bench-${String(i).padStart(5, '0')}.txt`);

            const timing = await measure(cdp, `upload-${files}x${bytes}@${latencyMs}`, files, async () => {
                await pickFiles(extensionPage, names.map(name => ({ name, content })));
                await expect(extensionPage.locator(sel.uploadProgressClose)).toHaveText(/Stop uploading/);
                await expect(extensionPage.locator(sel.uploadProgressClose))
                    .toHaveText('Close', { timeout: testInfo.timeout });
            });

            expect(await listKeys(s3, undefined, 'bench-')).toEqual(names);
            report(testInfo, 'upload-bench', { files, bytes, latencyMs, ...timing });
            await clearBucket(s3);
        });
    }
});

test.describe('Folder copy throughput (extension mode, MiniStack backend)', () => {
    for (const { files, bytes, latencyMs } of copyCases) {
        test(`a folder of ${files} files of ${bytes} B at ${latencyMs} ms latency`, async ({ extensionPage, openSeeded }, testInfo) => {
            await clearBucket(s3);
            const names = Array.from({ length: files }, (_, i) => `f-${String(i).padStart(5, '0')}.txt`);
            // seedBucket writes a short body per key: the copy is server-side, so the size is
            // the server's business, and what is timed is the queue around it.
            await seedBucket(s3, [...names.map(name => `src/${name}`), 'dest/.placeholder']);
            await openSeeded();
            const cdp = await emulating(extensionPage, latencyMs);
            await openRowMenu(extensionPage, 'src', 'Copy');

            const timing = await measure(cdp, `copy-${files}x${bytes}@${latencyMs}`, files, async () => {
                await openRowMenu(extensionPage, 'dest', 'Paste');
                await expect(extensionPage.locator(sel.transferProgressClose))
                    .toHaveText('Close', { timeout: testInfo.timeout });
            });

            expect(await listKeys(s3, undefined, 'dest/src/')).toEqual(names.map(name => `dest/src/${name}`));
            report(testInfo, 'folder-copy-bench', { files, bytes, latencyMs, ...timing });
            await clearBucket(s3);
        });
    }
});
