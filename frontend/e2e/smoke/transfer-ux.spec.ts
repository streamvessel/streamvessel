// The transfer UX smoke test (`pnpm run e2e:smoke`). Rules, scenarios and readings: README.md.
import { type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { type S3Client } from '@aws-sdk/client-s3';
import path from 'node:path';
import { mouseDrag } from '../helpers/dnd';
import { test, expect } from '../fixtures/extension';
import { DESKTOP_VIEWPORT } from '../fixtures/constants';
import { MINISTACK_DEFAULT_BUCKET, MINISTACK_ENDPOINT, MINISTACK_SECOND_BUCKET } from '../fixtures/ministack';
import { expandFolder, menuItem, openFileRowKebab, openFolderNodeKebab, openRowMenu, pickStorage } from '../helpers/explorer';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { explorerRowByPath, explorerRowCheckboxByPath, sel } from '../helpers/selectors';
import { s3ErrorXml } from '../helpers/upload';
import { attachReading, type Reading } from './summary';

const PANE = 'app-explorer-pane';
const ADD_PANE = '[data-testid="add-pane"]';
const LOAD_MORE = '[data-testid="explorer-load-more"]';
const WRITE_DELAY_MS = 250;
/** A list row, not its menu button, whose test id shares the prefix. */
const FILE_ROWS = '[data-testid^="file-row-"]:not([data-testid^="file-row-menu-"])';
/** 1,100 files: a first page of 1,000 and one more page, fetched ahead and held back. */
const BIG = Array.from({ length: 1100 }, (_, i) => `big/f${String(i).padStart(4, '0')}.txt`);

type StorageWatch = { lists: () => number; reset: () => void };

/** The scenario id this test is filed under: the first word of its title. */
const scenario = () => test.info().title.split(' ')[0];

/** Routes a scenario added to the worker's context, taken off after it so none outlives it. */
const routesAdded: (() => Promise<void>)[] = [];

async function routeStorage(context: BrowserContext, handler: (route: Route) => Promise<void>): Promise<void> {
    const url = `${MINISTACK_ENDPOINT}/**`;
    await context.route(url, handler);
    routesAdded.push(() => context.unroute(url, handler));
}

/** Holds every write back so transfers can be watched, and counts the listings sent. */
async function slowStorage(context: BrowserContext, delayMs = WRITE_DELAY_MS): Promise<StorageWatch> {
    let lists = 0;
    await routeStorage(context, async route => {
        const request = route.request();
        if (request.method() === 'GET' && /[?&](list-type=2|delimiter=)/.test(request.url())) {
            lists++;
        }
        if (['PUT', 'DELETE', 'POST'].includes(request.method())) {
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
        await route.continue();
    });
    return { lists: () => lists, reset: () => { lists = 0; } };
}

/**
 * Waits through a quiet period on purpose: what is checked is that nothing happens in it (no
 * mask, no row coming back), which no condition can wait for.
 */
async function holdQuiet(page: Page, ms = 1500): Promise<void> {
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the quiet period is what is observed
    await page.waitForTimeout(ms);
}

/** Counts every loading mask that appears from now on, samples a row count, and zeroes `storage`. */
async function startWatching(page: Page, rows: string | null, paneIndex: number | null = null,
                             storage?: StorageWatch): Promise<void> {
    storage?.reset();
    await page.evaluate(({ masks, rows, paneIndex, pane }) => {
        const w = window as unknown as { __smoke: { masks: number; counts: number[]; stop: () => void } };
        const state = { masks: 0, counts: [] as number[], stop: () => {} };
        const observer = new MutationObserver(records => {
            for (const record of records) {
                record.addedNodes.forEach(node => {
                    if (node instanceof Element && (node.matches(masks) || node.querySelector(masks))) {
                        state.masks++;
                    }
                });
            }
        });
        observer.observe(document.body, { subtree: true, childList: true });
        const scope = (): ParentNode => paneIndex === null
            ? document : document.querySelectorAll(pane)[paneIndex] ?? document;
        const timer = rows === null ? 0 : window.setInterval(
            () => state.counts.push(scope().querySelectorAll(rows).length), 100);
        state.stop = () => { observer.disconnect(); window.clearInterval(timer); };
        w.__smoke = state;
    }, { masks: sel.loadingMasks, rows, paneIndex, pane: PANE });
}

/** Holds a quiet period, stops watching, files the readings under this scenario (+ `suffix`) and checks no mask showed. */
async function settle(page: Page, storage?: StorageWatch, quietMs = 1500, suffix = ''): Promise<Reading> {
    await holdQuiet(page, quietMs);
    const seen = await page.evaluate(() => {
        const w = window as unknown as { __smoke: { masks: number; counts: number[]; stop: () => void } };
        w.__smoke.stop();
        return { masks: w.__smoke.masks, counts: w.__smoke.counts.filter((c, i, all) => i === 0 || c !== all[i - 1]) };
    });
    const reading: Reading = { ...seen, lists: storage?.lists() ?? 0 };
    await attachReading(test.info(), `${scenario()}${suffix}`, reading);
    // The first rule, checked by every scenario: nothing blinks.
    expect.soft(reading.masks, suffix === '-undo' ? 'loading masks during the undo' : 'loading masks').toBe(0);
    return reading;
}

/** Both buckets, to compare what Undo brings back against. */
async function snapshot(s3: S3Client): Promise<{ first: string[]; second: string[] }> {
    const [first, second] = await Promise.all([listKeys(s3), listKeys(s3, MINISTACK_SECOND_BUCKET)]);
    return { first, second };
}

/**
 * Presses the Undo the action offered and watches the way back as the way there: storage holds
 * exactly what it held before the action, no mask appears, and `restored` checks the screen.
 */
async function undoAndWatch(page: Page, s3: S3Client, before: { first: string[]; second: string[] },
                            watch: { rows: string | null; paneIndex?: number; storage?: StorageWatch },
                            restored: () => Promise<void>, timeout = 60_000): Promise<void> {
    const undo = page.locator(sel.undoAction);
    await expect(undo, 'Undo is offered').toBeVisible({ timeout: 5_000 });
    await startWatching(page, watch.rows, watch.paneIndex ?? null, watch.storage);
    await undo.click();
    await expect.poll(() => snapshot(s3), { timeout, intervals: [500, 1000] }).toEqual(before);
    await settle(page, watch.storage, 1500, '-undo');
    await restored();
}

/** The Explorer view (opened on it by openSeededExplorerView) with a second pane beside the first. */
async function twoPanes(page: Page): Promise<{ left: Locator; right: Locator }> {
    await page.setViewportSize(DESKTOP_VIEWPORT);
    const panes = page.locator(PANE);
    await page.locator(ADD_PANE).click();
    await expect(panes).toHaveCount(2);
    return { left: panes.nth(0), right: panes.nth(1) };
}

async function openIn(pane: Locator, ...folders: string[]): Promise<void> {
    for (const folder of folders) {
        await pane.locator(sel.feRowName(folder)).dblclick();
    }
}

async function select(pane: Locator, ...names: string[]): Promise<void> {
    for (const name of names) {
        await pane.locator(sel.feRowCheckbox(name)).click();
    }
}

/** Cut (or copy) the selection in `from`, then paste into the folder `to` shows. */
async function transfer(page: Page, from: Locator, to: Locator, verb: 'cut' | 'copy'): Promise<void> {
    await from.locator(sel.feFileList).click({ position: { x: 5, y: 5 } });
    await page.locator(`${verb === 'cut' ? sel.feActionCut : sel.feActionCopy} button`).click();
    await to.locator(sel.feFileList).click({ position: { x: 5, y: 5 } });
    await page.locator(`${sel.feActionPaste} button`).click();
}

test.beforeEach(async ({ s3 }) => {
    await Promise.all([clearBucket(s3), clearBucket(s3, MINISTACK_SECOND_BUCKET)]);
});

test.afterEach(async ({ extensionPage }) => {
    // The context is the worker's: a route left on it would hold back the next scenario's writes.
    await Promise.all(routesAdded.splice(0).map(unroute => unroute()));
    // With E2E_VIDEO_DIR set, each test's video is kept as <scenario id>.webm.
    const video = extensionPage.video();
    if (!video || !process.env['E2E_VIDEO_DIR']) { return; }
    await extensionPage.close();
    await video.saveAs(path.join(process.env['E2E_VIDEO_DIR'], `${scenario()}.webm`));
    await video.delete();
});

test.afterAll(async ({ s3 }) => {
    await clearBucket(s3, MINISTACK_SECOND_BUCKET);
});

const logs = (folder: string, n: number) => Array.from({ length: n }, (_, i) => `${folder}${i + 1}.log`);

test.describe('Transfer UX smoke — Explorer view', () => {
    test('E1 folders moved to another bucket leave the pane showing their parent, without a blink',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await Promise.all([
                seedBucket(s3, [...['d1/', 'd2/', 'd3/', 'd4/'].flatMap(d => logs(`logs/cf/${d}`, 6)), 'logs/cf/readme.txt']),
                seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET),
            ]);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await pickStorage(page, right, { bucket: MINISTACK_SECOND_BUCKET });
            await openIn(right, 'in');
            await openIn(left, 'logs', 'cf');
            await select(left, 'd1', 'd2', 'd3', 'd4');

            const before = await snapshot(s3);
            await startWatching(page, FILE_ROWS, 0, storage);
            await transfer(page, left, right, 'cut');
            await expect.poll(() => listKeys(s3), { timeout: 60_000 }).toEqual(['logs/cf/readme.txt']);
            await expect(left.locator(sel.feRow('d1'))).toHaveCount(0, { timeout: 10_000 });
            const readings = await settle(page, storage);

            for (const d of ['d1', 'd2', 'd3', 'd4']) {
                await expect.soft(left.locator(sel.feRow(d)), `${d} left the list`).toHaveCount(0);
                await expect.soft(left.locator(sel.feFolderNode(`logs/cf/${d}`)), `${d} left the folder tree`).toHaveCount(0);
                await expect.soft(right.locator(sel.feRow(d)), `${d} arrived on the right`).toBeVisible();
            }
            await expect.soft(left.locator(sel.feRow('readme.txt'))).toBeVisible();
            expect.soft(readings.lists, 'listings during the move: fewer than the objects moved').toBeLessThan(24);

            await undoAndWatch(page, s3, before, { rows: FILE_ROWS, paneIndex: 0, storage }, async () => {
                for (const d of ['d1', 'd2', 'd3', 'd4']) {
                    await expect.soft(left.locator(sel.feRow(d)), `${d} came back`).toBeVisible();
                    await expect.soft(right.locator(sel.feRow(d)), `${d} left the right pane`).toHaveCount(0);
                }
                await expect.soft(left.locator(sel.feFolderNode('logs/cf/d1')), 'd1 came back to the folder tree').toBeVisible();
            });
        });

    test('E2 a pane inside a moving folder loses its files one by one, without a blink',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await Promise.all([
                seedBucket(s3, [...logs('logs/d1/', 12), 'logs/keep.txt']),
                seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET),
            ]);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await pickStorage(page, right, { bucket: MINISTACK_SECOND_BUCKET });
            await openIn(right, 'in');
            await openIn(left, 'logs', 'd1');
            await expect(left.locator(sel.feRow('12.log'))).toBeVisible();

            // Cut d1 from the folder tree, while the list shows inside it.
            const before = await snapshot(s3);
            await openFolderNodeKebab(page, 'logs/d1');
            await menuItem(page, 'Cut').click();
            await right.locator(sel.feFileList).click({ position: { x: 5, y: 5 } });
            await startWatching(page, FILE_ROWS, 0, storage);
            await page.locator(`${sel.feActionPaste} button`).click();
            await expect.poll(() => listKeys(s3), { timeout: 60_000 }).toEqual(['logs/keep.txt']);
            const readings = await settle(page, storage);

            await expect.soft(left.locator(FILE_ROWS)).toHaveCount(0);
            // Between all twelve and none, the list showed some: the files left one by one.
            expect.soft(readings.counts.some(c => c > 0 && c < 12), `row counts seen: ${readings.counts}`).toBe(true);
            expect.soft(readings.lists, 'listings during the move: fewer than the objects moved').toBeLessThan(12);

            await undoAndWatch(page, s3, before, { rows: FILE_ROWS, paneIndex: 0, storage }, async () => {
                await expect.soft(left.locator(FILE_ROWS), 'the files came back into the open folder').toHaveCount(12);
            });
        });

    test('E3 moving everything out empties the folders above, in the list and the folder tree',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await Promise.all([
                seedBucket(s3, [...logs('sv/7c/cf/d1/', 3), ...logs('sv/7c/cf/d2/', 3), 'other/.keep']),
                seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET),
            ]);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await pickStorage(page, right, { bucket: MINISTACK_SECOND_BUCKET });
            await openIn(right, 'in');
            await openIn(left, 'sv', '7c', 'cf');
            await select(left, 'd1', 'd2');

            const before = await snapshot(s3);
            await startWatching(page, null, null, storage);
            await transfer(page, left, right, 'cut');
            await expect.poll(() => listKeys(s3), { timeout: 60_000 }).toEqual(['other/.keep']);
            await expect(left.locator(sel.feFileListEmpty)).toBeVisible({ timeout: 10_000 });
            await settle(page, storage);

            // Going up is a navigation, and may show its load as any navigation does.
            await left.locator(sel.feBreadcrumb).getByText('sv', { exact: true }).click();
            await expect(left.locator(sel.feFileListEmpty)).toBeVisible({ timeout: 10_000 });

            await expect.soft(left.locator(sel.feFolderNode('sv/7c')), '7c left the folder tree').toHaveCount(0);
            await expect.soft(left.locator(sel.feFolderNode('sv/7c/cf')), 'cf left the folder tree').toHaveCount(0);

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await expect.soft(left.locator(sel.feRow('7c')), '7c came back to sv/').toBeVisible();
                await expect.soft(left.locator(sel.feFolderNode('sv/7c')), '7c came back to the folder tree').toBeVisible();
            });
        });

    test('E4 files leaving a subfolder: the parent pane does not blink, and the emptied subfolder goes',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, [...logs('logs/big/', 10), 'logs/other.txt', 'archive/.keep']);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await openIn(left, 'logs');
            await openIn(right, 'logs', 'big');
            await expect(right.locator(sel.feRow('10.log'))).toBeVisible();
            await right.locator(sel.feFileList).click({ position: { x: 5, y: 5 } });
            await page.keyboard.press('Control+a');
            await page.locator(`${sel.feActionCut} button`).click();
            await right.locator(sel.feBreadcrumb).getByText(MINISTACK_DEFAULT_BUCKET, { exact: true }).click();
            await openIn(right, 'archive');

            const before = await snapshot(s3);
            await startWatching(page, FILE_ROWS, 0, storage);
            await page.locator(`${sel.feActionPaste} button`).click();
            await expect.poll(() => listKeys(s3), { timeout: 60_000 })
                .toEqual(['archive/.keep', ...logs('archive/', 10).sort(), 'logs/other.txt'].sort());
            await expect(left.locator(sel.feRow('big'))).toHaveCount(0, { timeout: 10_000 });
            const readings = await settle(page, storage);

            await expect.soft(left.locator(sel.feRow('other.txt'))).toBeVisible();
            await expect.soft(right.locator(sel.feRow('10.log'))).toBeVisible();
            expect.soft(readings.lists, 'listings during the move: fewer than the objects moved').toBeLessThan(10);

            await undoAndWatch(page, s3, before, { rows: FILE_ROWS, paneIndex: 0, storage }, async () => {
                await expect.soft(left.locator(sel.feRow('big')), 'big came back').toBeVisible();
                await expect.soft(right.locator(sel.feRow('1.log')), 'the files left archive/').toHaveCount(0);
            });
        });

    test('E5 a folder copied to the other pane: the source stays, the copy shows, nothing blinks',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await Promise.all([
                seedBucket(s3, [...logs('logs/d1/', 8), 'logs/keep.txt']),
                seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET),
            ]);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await pickStorage(page, right, { bucket: MINISTACK_SECOND_BUCKET });
            await openIn(right, 'in');
            await openIn(left, 'logs');
            await select(left, 'd1');

            await startWatching(page, null, null, storage);
            await transfer(page, left, right, 'copy');
            await expect.poll(async () => (await listKeys(s3, MINISTACK_SECOND_BUCKET)).length, { timeout: 60_000 }).toBe(9);
            await settle(page, storage);

            await expect.soft(left.locator(sel.feRow('d1'))).toBeVisible();
            await expect.soft(right.locator(sel.feRow('d1'))).toBeVisible();
        });

    test('E6 a deleted folder starts at once under a dialog, and leaves once it is gone',
        async ({ extensionPage: page, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, [...logs('logs/d1/', 4), 'logs/keep.txt']);
            await openSeededExplorerView();
            const { left } = await twoPanes(page);
            await openIn(left, 'logs');
            await select(left, 'd1');

            await startWatching(page, null);
            await page.locator(`${sel.feActionDelete} button`).click();
            await page.locator(sel.deleteConfirmAccept).click();
            await expect(page.locator(sel.folderDeleteOutcome)).toHaveText('4 objects deleted.', { timeout: 30_000 });
            await expect.soft(page.locator(sel.undoAction), 'a folder delete has no Undo').toHaveCount(0);
            await page.locator(sel.folderDeleteClose).click();
            await expect.soft(left.locator(sel.feRow('d1')), 'the row left').toHaveCount(0);
            await expect.soft(left.locator(sel.feFolderNode('logs/d1')), 'the tree node left').toHaveCount(0);
            await settle(page, undefined, 0);
            expect(await listKeys(s3)).not.toContain('logs/d1/1.log');
        });

    test('E7 a row moved off a later page does not come back when scrolled to',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, [...BIG, 'out/.keep']);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await openIn(left, 'big');
            await openIn(right, 'big');
            // The right pane scrolls to the end and moves the last file; the left never scrolled.
            await expect(right.locator(sel.feRow('f0000.txt'))).toBeVisible();
            await scrollToEndUntil(right, sel.feRow('f1099.txt'));
            await openFileRowKebab(page, 'f1099.txt', right);
            await menuItem(page, 'Cut').click();
            await right.locator(sel.feBreadcrumb).getByText(MINISTACK_DEFAULT_BUCKET, { exact: true }).click();
            await openIn(right, 'out');

            const before = await snapshot(s3);
            await startWatching(page, null, null, storage);
            await page.locator(`${sel.feActionPaste} button`).click();
            await expect.poll(() => listKeys(s3), { timeout: 30_000 }).toContain('out/f1099.txt');
            await scrollToEndUntil(left, sel.feRow('f1098.txt'));
            await settle(page, storage, 0);

            await expect.soft(left.locator(sel.feRow('f1099.txt')), 'the moved row stays gone').toHaveCount(0);

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await scrollToEndUntil(left, sel.feRow('f1099.txt'));
                await expect.soft(left.locator(sel.feRow('f1099.txt')), 'f1099.txt came back').toBeVisible();
            });
        });
});

/** Ticks (or unticks) tree-table rows by path. */
async function toggleTreeRows(page: Page, paths: string[]): Promise<void> {
    for (const rowPath of paths) {
        await page.locator(explorerRowCheckboxByPath(rowPath)).click();
    }
}

/** Scrolls a pane's list to its end, again as later pages land, until `target` is on screen. */
async function scrollToEndUntil(pane: Locator, target: string): Promise<void> {
    await expect(async () => {
        await pane.locator(`${sel.feFileList} .p-virtualscroller`).first().evaluate(el => { el.scrollTop = el.scrollHeight; });
        await expect(pane.locator(target)).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 20_000 });
}

test.describe('Transfer UX smoke — tree-table view', () => {
    test('T1 a folder moved within the bucket leaves in place, its emptied parent goes, nothing blinks',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            await seedBucket(s3, [...logs('src/d1/', 10), 'dst/.keep', 'keep.txt']);
            const storage = await slowStorage(context);
            await openSeeded();
            await expandFolder(page, 'src');
            await expandFolder(page, 'src/d1');
            await expect(page.locator(explorerRowByPath('src/d1/10.log'))).toBeVisible();

            const before = await snapshot(s3);
            await openRowMenu(page, 'src/d1', 'Cut');
            await startWatching(page, 'tr[data-testid^="explorer-row-src/d1/"]', null, storage);
            await openRowMenu(page, 'dst', 'Paste');
            await expect.poll(() => listKeys(s3), { timeout: 60_000 })
                .toEqual(['dst/.keep', ...logs('dst/d1/', 10), 'keep.txt'].sort());
            const readings = await settle(page, storage, 2000);

            await expect.soft(page.locator(explorerRowByPath('src/d1')), 'the moved folder left').toHaveCount(0);
            await expect.soft(page.locator(explorerRowByPath('src')), 'the folder it emptied left').toHaveCount(0);
            await expect.soft(page.locator(explorerRowByPath('keep.txt'))).toBeVisible();
            expect.soft(readings.counts.some(c => c > 0 && c < 10), `row counts seen: ${readings.counts}`).toBe(true);
            expect.soft(readings.lists, 'listings during the move: fewer than the objects moved').toBeLessThan(10);

            await undoAndWatch(page, s3, before, { rows: 'tr[data-testid^="explorer-row-src/"]', storage }, async () => {
                await expect.soft(page.locator(explorerRowByPath('src')), 'src came back').toBeVisible();
            });
        });

    test('T2 a folder copied within the bucket: the source stays, nothing blinks',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            await seedBucket(s3, [...logs('src/d1/', 6), 'dst/.keep']);
            const storage = await slowStorage(context);
            await openSeeded();
            await expandFolder(page, 'src');

            await openRowMenu(page, 'src/d1', 'Copy');
            await startWatching(page, null, null, storage);
            await openRowMenu(page, 'dst', 'Paste');
            await expect.poll(async () => (await listKeys(s3)).length, { timeout: 60_000 }).toBe(13);
            await settle(page, storage);

            await expect.soft(page.locator(explorerRowByPath('src/d1'))).toBeVisible();
        });

    test('T3 files moved out of a folder leave one by one, and the folder goes once empty',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            await seedBucket(s3, [...logs('a/b/', 8), 'out/.keep', 'keep.txt']);
            const storage = await slowStorage(context);
            await openSeeded();
            await expandFolder(page, 'a');
            await expandFolder(page, 'a/b');
            const files = logs('a/b/', 8);
            await toggleTreeRows(page, files);
            await page.locator(`${sel.feActionCut} button`).click();
            // Untick them again: Paste from a row's menu goes to that row, not to the selection.
            await toggleTreeRows(page, files);
            const before = await snapshot(s3);
            await startWatching(page, 'tr[data-testid^="explorer-row-a/b/"]', null, storage);
            await openRowMenu(page, 'out', 'Paste');
            await expect.poll(() => listKeys(s3), { timeout: 60_000 })
                .toEqual(['keep.txt', 'out/.keep', ...logs('out/', 8)].sort());
            const readings = await settle(page, storage, 2000);

            await expect.soft(page.locator(explorerRowByPath('a/b')), 'the emptied folder left').toHaveCount(0);
            await expect.soft(page.locator(explorerRowByPath('a')), 'the folder above it left').toHaveCount(0);
            expect.soft(readings.counts.some(c => c > 0 && c < 8), `row counts seen: ${readings.counts}`).toBe(true);

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await expect.soft(page.locator(explorerRowByPath('a')), 'a came back').toBeVisible();
            });
        });

    test('T4 a deleted folder starts at once under a dialog, and leaves once it is gone',
        async ({ extensionPage: page, openSeeded, s3 }) => {
            await seedBucket(s3, [...logs('logs/d1/', 4), 'keep.txt']);
            await openSeeded();
            await expandFolder(page, 'logs');

            await startWatching(page, null);
            await openRowMenu(page, 'logs/d1', 'Delete');
            await page.locator(sel.deleteConfirmAccept).click();
            await page.locator(sel.folderDeleteClose).click({ timeout: 30_000 });
            await expect.soft(page.locator(explorerRowByPath('logs/d1')), 'the row left').toHaveCount(0);
            await settle(page, undefined, 0);
        });
});

test.describe('Transfer UX smoke — drag and drop', () => {
    test('D1 a folder dragged into the other pane moves there, and leaves this one, without a blink',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await Promise.all([
                seedBucket(s3, [...logs('logs/d1/', 10), 'logs/keep.txt']),
                seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET),
            ]);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await pickStorage(page, right, { bucket: MINISTACK_SECOND_BUCKET });
            await openIn(right, 'in');
            await openIn(left, 'logs');

            const before = await snapshot(s3);
            await startWatching(page, null, null, storage);
            await mouseDrag(page, left.locator(sel.feRowName('d1')), right.locator(sel.feFileList));
            await expect.poll(() => listKeys(s3), { timeout: 60_000 }).toEqual(['logs/keep.txt']);
            await settle(page, storage);

            await expect.soft(left.locator(sel.feRow('d1')), 'd1 left the list').toHaveCount(0);
            await expect.soft(left.locator(sel.feFolderNode('logs/d1')), 'd1 left the folder tree').toHaveCount(0);
            await expect.soft(right.locator(sel.feRow('d1')), 'd1 arrived on the right').toBeVisible();

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await expect.soft(left.locator(sel.feRow('d1')), 'd1 came back').toBeVisible();
                await expect.soft(right.locator(sel.feRow('d1')), 'd1 left the right pane').toHaveCount(0);
            });
        });

    test('D2 a folder Ctrl+dragged into the other pane is copied: both panes show it, nothing blinks',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await Promise.all([
                seedBucket(s3, [...logs('logs/d1/', 8), 'logs/keep.txt']),
                seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET),
            ]);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await pickStorage(page, right, { bucket: MINISTACK_SECOND_BUCKET });
            await openIn(right, 'in');
            await openIn(left, 'logs');

            await startWatching(page, null, null, storage);
            await mouseDrag(page, left.locator(sel.feRowName('d1')), right.locator(sel.feFileList), { modifiers: ['Control'] });
            await expect.poll(async () => (await listKeys(s3, MINISTACK_SECOND_BUCKET)).length, { timeout: 60_000 }).toBe(9);
            await settle(page, storage);

            await expect.soft(left.locator(sel.feRow('d1'))).toBeVisible();
            await expect.soft(right.locator(sel.feRow('d1'))).toBeVisible();
        });

    test('D3 selected files dragged onto a folder in the same pane leave one by one, without a blink',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, [...logs('logs/', 6), 'logs/archive/.keep']);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left } = await twoPanes(page);
            await openIn(left, 'logs');
            await select(left, ...logs('', 6));

            const before = await snapshot(s3);
            await startWatching(page, FILE_ROWS, 0, storage);
            await mouseDrag(page, left.locator(sel.feRowName('1.log')), left.locator(sel.feRow('archive')));
            await expect.poll(() => listKeys(s3), { timeout: 60_000 })
                .toEqual(['logs/archive/.keep', ...logs('logs/archive/', 6)].sort());
            const readings = await settle(page, storage);

            await expect.soft(left.locator(sel.feRow('1.log'))).toHaveCount(0);
            await expect.soft(left.locator(sel.feRow('archive'))).toBeVisible();
            expect.soft(readings.counts.some(c => c > 2 && c < 8), `row counts seen: ${readings.counts}`).toBe(true);

            await undoAndWatch(page, s3, before, { rows: FILE_ROWS, paneIndex: 0, storage }, async () => {
                await expect.soft(left.locator(sel.feRow('1.log')), 'the files came back').toBeVisible();
                await expect.soft(left.locator(FILE_ROWS), 'all of them').toHaveCount(7);
            });
        });

    test('D4 a file dragged onto a folder in the folder tree moves there, without a blink',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['logs/a.log', 'logs/b.log', 'archive/.keep']);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left } = await twoPanes(page);
            await openIn(left, 'logs');

            const before = await snapshot(s3);
            await startWatching(page, null, null, storage);
            await mouseDrag(page, left.locator(sel.feRowName('a.log')), left.locator(sel.feFolderNode('archive')));
            await expect.poll(() => listKeys(s3), { timeout: 30_000 })
                .toEqual(['archive/.keep', 'archive/a.log', 'logs/b.log']);
            await settle(page, storage);

            await expect.soft(left.locator(sel.feRow('a.log'))).toHaveCount(0);
            await expect.soft(left.locator(sel.feRow('b.log'))).toBeVisible();

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await expect.soft(left.locator(sel.feRow('a.log')), 'a.log came back').toBeVisible();
            });
        });

    test('D5 tree-table: a folder dragged onto another leaves in place, and its emptied parent goes',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            await seedBucket(s3, [...logs('src/d1/', 8), 'dst/.keep', 'keep.txt']);
            const storage = await slowStorage(context);
            await openSeeded();
            await expandFolder(page, 'src');
            await expandFolder(page, 'src/d1');
            await expect(page.locator(explorerRowByPath('src/d1/8.log'))).toBeVisible();

            const before = await snapshot(s3);
            await startWatching(page, 'tr[data-testid^="explorer-row-src/d1/"]', null, storage);
            await mouseDrag(page, sel.explorerRowName('src/d1'), explorerRowByPath('dst'));
            await expect.poll(() => listKeys(s3), { timeout: 60_000 })
                .toEqual(['dst/.keep', ...logs('dst/d1/', 8), 'keep.txt'].sort());
            const readings = await settle(page, storage, 2000);

            await expect.soft(page.locator(explorerRowByPath('src/d1'))).toHaveCount(0);
            await expect.soft(page.locator(explorerRowByPath('src')), 'the folder it emptied left').toHaveCount(0);
            expect.soft(readings.counts.some(c => c > 0 && c < 8), `row counts seen: ${readings.counts}`).toBe(true);

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await expect.soft(page.locator(explorerRowByPath('src')), 'src came back').toBeVisible();
            });
        });

    test('D6 tree-table: a file Ctrl+dragged onto a folder is copied, the source stays, nothing blinks',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            await seedBucket(s3, ['a.log', 'dst/.keep']);
            const storage = await slowStorage(context);
            await openSeeded();
            await expect(page.locator(explorerRowByPath('a.log'))).toBeVisible();

            await startWatching(page, null, null, storage);
            await mouseDrag(page, sel.explorerRowName('a.log'), explorerRowByPath('dst'), { modifiers: ['Control'] });
            await expect.poll(() => listKeys(s3), { timeout: 30_000 }).toEqual(['a.log', 'dst/.keep', 'dst/a.log']);
            await settle(page, storage);

            await expect.soft(page.locator(explorerRowByPath('a.log'))).toBeVisible();
        });
});

/**
 * Drags between the folder tree and the file list, in one pane and across panes. Each moves d1
 * (8 files) out of logs/, which keeps keep.txt. Real mouse drags (mouseDrag): synthetic events
 * miss a drag the browser never starts.
 */
test.describe('Transfer UX smoke — drag and drop between the folder tree and the file list', () => {
    type End = (panes: { left: Locator; right: Locator }) => Locator;
    const cases: { id: string; title: string; from: End; to: End; rightOpens: string[]; landsIn: string; arrived: End }[] = [
        { id: 'D7', title: 'a folder dragged from the folder tree onto a folder in the file list',
          from: p => p.left.locator(sel.feFolderNode('logs/d1')), to: p => p.left.locator(sel.feRow('archive')), rightOpens: [], landsIn: MINISTACK_DEFAULT_BUCKET, arrived: p => p.left.locator(sel.feRow('archive')) },
        { id: 'D8', title: 'a folder dragged from the file list onto a folder in the folder tree',
          from: p => p.left.locator(sel.feRowName('d1')), to: p => p.left.locator(sel.feFolderNode('logs/archive')), rightOpens: [], landsIn: MINISTACK_DEFAULT_BUCKET, arrived: p => p.left.locator(sel.feRow('archive')) },
        { id: 'D9', title: 'a folder dragged within the folder tree',
          from: p => p.left.locator(sel.feFolderNode('logs/d1')), to: p => p.left.locator(sel.feFolderNode('logs/archive')), rightOpens: [], landsIn: MINISTACK_DEFAULT_BUCKET, arrived: p => p.left.locator(sel.feRow('archive')) },
        { id: 'D10', title: 'a folder dragged from one pane\'s folder tree into the other pane\'s file list',
          from: p => p.left.locator(sel.feFolderNode('logs/d1')), to: p => p.right.locator(sel.feFileList), rightOpens: ['in'], landsIn: MINISTACK_SECOND_BUCKET,
          arrived: p => p.right.locator(sel.feFolderNode('in/d1')).or(p.right.locator(sel.feRow('d1'))).first() },
        { id: 'D11', title: 'a folder dragged from one pane\'s file list onto the other pane\'s folder tree',
          from: p => p.left.locator(sel.feRowName('d1')), to: p => p.right.locator(sel.feFolderNode('in')), rightOpens: ['in'], landsIn: MINISTACK_SECOND_BUCKET,
          arrived: p => p.right.locator(sel.feFolderNode('in/d1')).or(p.right.locator(sel.feRow('d1'))).first() },
        { id: 'D12', title: 'a folder dragged from one pane\'s folder tree onto the other pane\'s folder tree',
          from: p => p.left.locator(sel.feFolderNode('logs/d1')), to: p => p.right.locator(sel.feFolderNode('in')), rightOpens: ['in'], landsIn: MINISTACK_SECOND_BUCKET,
          arrived: p => p.right.locator(sel.feFolderNode('in/d1')).or(p.right.locator(sel.feRow('d1'))).first() },
    ];

    for (const c of cases) {
        test(`${c.id} ${c.title} moves it, and it leaves the list and the tree without a blink`,
            async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
                await Promise.all([
                    seedBucket(s3, [...logs('logs/d1/', 8), 'logs/archive/.keep', 'logs/keep.txt']),
                    seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET),
                ]);
                const storage = await slowStorage(context);
                await openSeededExplorerView();
                const panes = await twoPanes(page);
                await pickStorage(page, panes.right, { bucket: MINISTACK_SECOND_BUCKET });
                await openIn(panes.right, ...c.rightOpens);
                await openIn(panes.left, 'logs');
                await expect(panes.left.locator(sel.feFolderNode('logs/d1'))).toBeVisible();

                const before = await snapshot(s3);
                await startWatching(page, null, null, storage);
                await mouseDrag(page, c.from(panes), c.to(panes));
                await expect.poll(async () => (await listKeys(s3, c.landsIn)).filter(k => /\/d1\//.test(k)).length, { timeout: 60_000 }).toBe(8);
                await expect.poll(async () => (await listKeys(s3)).filter(k => k.startsWith('logs/d1/')).length, { timeout: 30_000 }).toBe(0);
                await settle(page, storage);

                await expect.soft(panes.left.locator(sel.feRow('d1')), 'd1 left the list').toHaveCount(0);
                await expect.soft(panes.left.locator(sel.feFolderNode('logs/d1')), 'd1 left the folder tree').toHaveCount(0);
                await expect.soft(panes.left.locator(sel.feRow('keep.txt'))).toBeVisible();
                await expect.soft(c.arrived(panes), 'd1 shows where it landed').toBeVisible();

                await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                    await expect.soft(panes.left.locator(sel.feRow('d1')), 'd1 came back to the list').toBeVisible();
                    await expect.soft(panes.left.locator(sel.feFolderNode('logs/d1')), 'd1 came back to the tree').toBeVisible();
                });
            });
    }
});

test.describe('Transfer UX smoke — tree-table over 1,000 rows', () => {
    const scroller = (page: Page) => page.locator('app-s3-explorer .p-virtualscroller').first();

    test('L1 a row moved out of a paged folder leaves in place, and Load more still finishes the folder',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            // aout/ sorts before big/, so it stays at the top while big/ holds 1000 rows.
            await seedBucket(s3, [...BIG, 'aout/.keep']);
            const storage = await slowStorage(context);
            await openSeeded();
            await expandFolder(page, 'big');
            await expect(page.locator(explorerRowByPath('big/f0005.txt'))).toBeVisible({ timeout: 20_000 });

            const before = await snapshot(s3);
            await openRowMenu(page, 'big/f0005.txt', 'Cut');
            await startWatching(page, null, null, storage);
            await openRowMenu(page, 'aout', 'Paste');
            await expect.poll(async () => listKeys(s3, MINISTACK_DEFAULT_BUCKET, 'aout/'), { timeout: 30_000 })
                .toContain('aout/f0005.txt');
            await expect.soft(page.locator(explorerRowByPath('big/f0005.txt')), 'the moved row left').toHaveCount(0);
            await settle(page, storage);

            const loadMore = page.locator(LOAD_MORE).getByRole('button', { name: 'Load more' });
            await expect(async () => {
                await scroller(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
                await expect(loadMore).toBeVisible({ timeout: 300 });
            }).toPass({ timeout: 10_000 });
            await loadMore.click();
            await expect.soft(page.locator(LOAD_MORE), 'the folder is complete').toHaveCount(0);
            await scroller(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
            await expect.soft(page.locator(explorerRowByPath('big/f1099.txt')), 'the last row shows').toBeVisible();

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await scroller(page).evaluate(el => { el.scrollTop = 0; });
                await expect.soft(page.locator(explorerRowByPath('big/f0005.txt')), 'f0005.txt came back').toBeVisible();
            });
        });

    test('L2 a 1,100-file folder moved while expanded empties in place and goes, without a blink',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            test.setTimeout(300_000);
            await seedBucket(s3, [...BIG, 'aout/.keep']);
            // Writes at full speed: 1,100 objects at the usual delay would take minutes.
            const storage = await slowStorage(context, 0);
            await openSeeded();
            await expandFolder(page, 'big');
            await expect(page.locator(explorerRowByPath('big/f0000.txt'))).toBeVisible({ timeout: 20_000 });

            const before = await snapshot(s3);
            await openRowMenu(page, 'big', 'Cut');
            await startWatching(page, 'tr[data-testid^="explorer-row-big/"]', null, storage);
            await openRowMenu(page, 'aout', 'Paste');
            await expect.poll(async () => (await listKeys(s3, MINISTACK_DEFAULT_BUCKET, 'big/')).length, { timeout: 240_000, intervals: [2000] })
                .toBe(0);
            await settle(page, storage, 2000);
            

            await expect.soft(page.locator(explorerRowByPath('big')), 'the moved folder left').toHaveCount(0);
            await expect.soft(page.locator(LOAD_MORE), 'no Load more is left behind').toHaveCount(0);

            await undoAndWatch(page, s3, before, { rows: 'tr[data-testid^="explorer-row-big/"]', storage }, async () => {
                await expect.soft(page.locator(explorerRowByPath('big')), 'big came back').toBeVisible();
            }, 240_000);
        });
});

/** A folder rename on S3 moves every object under it, so it is a transfer too, with an Undo. */
test.describe('Transfer UX smoke — rename', () => {
    test('R1 a folder renamed in the Explorer keeps its place in the list and tree, and Undo renames it back',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, [...logs('logs/d1/', 8), 'logs/keep.txt']);
            const storage = await slowStorage(context);
            await openSeededExplorerView();
            const { left } = await twoPanes(page);
            await openIn(left, 'logs');
            await select(left, 'd1');
            const before = await snapshot(s3);

            await startWatching(page, null, null, storage);
            await page.locator(`${sel.feActionRename} button`).click();
            await page.locator(sel.renameInput).fill('d1-renamed');
            await page.locator(sel.renameSubmit).click();
            await expect.poll(() => listKeys(s3), { timeout: 60_000 })
                .toEqual([...logs('logs/d1-renamed/', 8), 'logs/keep.txt'].sort());
            await settle(page, storage);

            await expect.soft(left.locator(sel.feRow('d1-renamed')), 'the new name shows').toBeVisible();
            await expect.soft(left.locator(sel.feRow('d1')), 'the old name is gone').toHaveCount(0);
            await expect.soft(left.locator(sel.feFolderNode('logs/d1-renamed')), 'the tree has the new name').toBeVisible();
            await expect.soft(left.locator(sel.feFolderNode('logs/d1')), 'the tree lost the old name').toHaveCount(0);

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await expect.soft(left.locator(sel.feRow('d1')), 'the old name is back').toBeVisible();
                await expect.soft(left.locator(sel.feRow('d1-renamed')), 'the new name is gone').toHaveCount(0);
                await expect.soft(left.locator(sel.feFolderNode('logs/d1')), 'the tree has the old name back').toBeVisible();
            });
        });

    test('R2 a folder renamed in the tree-table keeps its place, and Undo renames it back',
        async ({ extensionPage: page, context, openSeeded, s3 }) => {
            await seedBucket(s3, [...logs('logs/d1/', 8), 'logs/keep.txt']);
            const storage = await slowStorage(context);
            await openSeeded();
            await expandFolder(page, 'logs');
            const before = await snapshot(s3);

            await startWatching(page, null, null, storage);
            await openRowMenu(page, 'logs/d1', 'Rename');
            await page.locator(sel.renameInput).fill('d1-renamed');
            await page.locator(sel.renameSubmit).click();
            await expect.poll(() => listKeys(s3), { timeout: 60_000 })
                .toEqual([...logs('logs/d1-renamed/', 8), 'logs/keep.txt'].sort());
            await settle(page, storage);

            await expect.soft(page.locator(explorerRowByPath('logs/d1-renamed')), 'the new name shows').toBeVisible();
            await expect.soft(page.locator(explorerRowByPath('logs/d1')), 'the old name is gone').toHaveCount(0);

            await undoAndWatch(page, s3, before, { rows: null, storage }, async () => {
                await expect.soft(page.locator(explorerRowByPath('logs/d1')), 'the old name is back').toBeVisible();
                await expect.soft(page.locator(explorerRowByPath('logs/d1-renamed')), 'the new name is gone').toHaveCount(0);
            });
        });
});

/**
 * A change that needs a re-list arrives while the folder's listing is in flight, so the re-list
 * waits for it; then that listing fails. The re-list must still run. Here the change is a
 * subfolder emptied by a move, which only a listing can show gone.
 */
test.describe('Transfer UX smoke — a change during a listing that fails', () => {
    test('F1 a subfolder emptied while the folder\'s listing fails still goes, once that listing has failed',
        async ({ extensionPage: page, context, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, [...logs('logs/big/', 6), 'logs/other.txt', 'archive/.keep']);
            await openSeededExplorerView();
            const { left, right } = await twoPanes(page);
            await openIn(left, 'logs');
            await openIn(right, 'logs', 'big');
            await expect(right.locator(sel.feRow('6.log'))).toBeVisible();
            await right.locator(sel.feFileList).click({ position: { x: 5, y: 5 } });
            await page.keyboard.press('Control+a');
            await page.locator(`${sel.feActionCut} button`).click();
            await right.locator(sel.feBreadcrumb).getByText(MINISTACK_DEFAULT_BUCKET, { exact: true }).click();
            await openIn(right, 'archive');

            // The next listing of logs/ is held back 5 s and then refused with a 400, which the SDK
            // does not retry. Only that one: the re-list after it must go through.
            let failNext = true;
            await routeStorage(context, async route => {
                const url = new URL(route.request().url());
                if (failNext && route.request().method() === 'GET' && url.searchParams.get('prefix') === 'logs/') {
                    failNext = false;
                    await new Promise(resolve => setTimeout(resolve, 5000));
                    await route.fulfill({ status: 400, contentType: 'application/xml',
                        body: s3ErrorXml('InvalidArgument', 'Refused by the smoke test.') });
                    return;
                }
                await route.continue();
            });
            await left.locator(sel.feFileList).click({ position: { x: 5, y: 5 } });
            await page.locator(`${sel.feActionRefresh} button`).click();

            await startWatching(page, FILE_ROWS, 0);
            await right.locator(sel.feFileList).click({ position: { x: 5, y: 5 } });
            await page.locator(`${sel.feActionPaste} button`).click();
            await expect.poll(() => listKeys(s3), { timeout: 30_000 })
                .toEqual(['archive/.keep', ...logs('archive/', 6), 'logs/other.txt'].sort());
            // The pane's re-list for the emptied big/ is asked for as the move ends, while the
            // held listing is still out: the failure has not come yet.
            await holdQuiet(page, 1500);
            await expect(page.locator('.p-toast-message-error'), 'the held listing is still out').toHaveCount(0);

            await expect(page.locator('.p-toast-message-error')).toBeVisible({ timeout: 10_000 });
            await expect.soft(left.locator(sel.feRow('big')), 'the emptied subfolder goes').toHaveCount(0, { timeout: 10_000 });
            await settle(page, undefined, 0);
            await expect.soft(left.locator(sel.feRow('other.txt'))).toBeVisible();
        });
});
