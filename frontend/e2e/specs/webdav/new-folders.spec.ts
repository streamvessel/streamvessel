import fs from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Page, Request } from '@playwright/test';
import { test, expect } from '../../fixtures/extension';
import { openExtensionPage, closeExtraPages } from '../../helpers/service-worker';
import { resetExtensionStorage } from '../../helpers/extension-storage';
import { makeBaselineStorage } from '../../fixtures/constants';
import { sel } from '../../helpers/selectors';
import { VIEWS } from '../../helpers/explorer-views';
import { openRowMenu } from '../../helpers/explorer';
import { makeWebDavServerSeed } from '../../helpers/webdav-seed';
import { MUTATING_VERBS } from '../../helpers/webdav-stub';
import { pickFolder } from '../../helpers/upload';
import { readWebDavFile, seedWebDavShare, SeedEntry, WEBDAV_SERVER } from '../../helpers/webdav-server';

/** What the page sent to the server: every write, and how many PUTs were open at once. */
interface Traffic {
    writes: { method: string; path: string }[];
    maxPutsOpen: number;
}

const isWrite = (request: Request) =>
    request.url().startsWith(WEBDAV_SERVER) && MUTATING_VERBS.includes(request.method());

const isPut = (request: Request) => isWrite(request) && request.method() === 'PUT';

/** Records the page's writes until the returned `stop` is called. */
function watchTraffic(context: BrowserContext): { traffic: Traffic; stop: () => void } {
    const traffic: Traffic = { writes: [], maxPutsOpen: 0 };
    let putsOpen = 0;
    const sent = (request: Request) => {
        if (!isWrite(request)) {
            return;
        }
        traffic.writes.push({
            method: request.method(),
            path: decodeURIComponent(new URL(request.url()).pathname),
        });
        if (isPut(request)) {
            traffic.maxPutsOpen = Math.max(traffic.maxPutsOpen, ++putsOpen);
        }
    };
    const settled = (request: Request) => {
        if (isPut(request)) {
            putsOpen--;
        }
    };
    context.on('request', sent);
    context.on('requestfinished', settled);
    context.on('requestfailed', settled);
    return {
        traffic,
        stop: () => {
            context.off('request', sent);
            context.off('requestfinished', settled);
            context.off('requestfailed', settled);
        },
    };
}

/** The paths written with `method`, sorted. */
const pathsOf = (traffic: Traffic, method: string) =>
    traffic.writes.filter(write => write.method === method).map(write => write.path).sort();

/**
 * Holds every MKCOL and PUT for a moment before it reaches the real server, so the timing
 * the assertions depend on does not depend on how fast loopback is: every file of a new
 * folder arrives while its MKCOL is still out, and the PUTs that run together overlap.
 */
async function slowWrites(page: Page): Promise<void> {
    await page.route(url => url.href.startsWith(WEBDAV_SERVER), async route => {
        const method = route.request().method();
        if (method === 'MKCOL' || method === 'PUT') {
            await new Promise(resolve => setTimeout(resolve, method === 'MKCOL' ? 400 : 150));
        }
        await route.continue();
    });
}

/**
 * Writing many files into new folders on the real Apache `mod_dav`, several at once.
 *
 * The connector shares one MKCOL per new folder between the files waiting on it
 * (`WebDavConnector.collection`); without that, mod_dav answers the losing MKCOLs with 403
 * and their files fail. Asserted from both ends: the requests the page sent and what the
 * server holds afterwards, read back over WebDAV.
 */
test.describe('writing many files into new folders on a real WebDAV server', () => {
    test.setTimeout(120_000);
    const seed = makeWebDavServerSeed();
    const collections = ['album/', 'album/a/', 'album/a/deep/', 'album/b/'];
    const files = collections.flatMap(folder => Array.from({ length: 12 },
        (_, i) => ({ key: `${folder}photo-${String(i).padStart(2, '0')}.txt`, body: `${folder}#${i}` })));

    /** Seeds the share, opens the connection in the tree-table, and holds its writes. */
    const open = async (context: BrowserContext, extensionId: string, entries: SeedEntry[]) => {
        await seedWebDavShare(entries);
        await resetExtensionStorage(context, { ...makeBaselineStorage(), ...seed.storage });
        await closeExtraPages(context);
        const page = await openExtensionPage(context, extensionId, `#/s3-explorer?open=${seed.id}`);
        await VIEWS[0].activate(page);
        await expect(page.locator(sel.explorerUploadButton)).toBeEnabled({ timeout: 20_000 });
        await slowWrites(page);
        return page;
    };

    const readBack = (prefix: string) =>
        Promise.all(files.map(file => readWebDavFile(`${prefix}${file.key}`)));

    test('uploads a folder three files at a time, each folder made once, every file once',
         async ({ context, extensionId }, testInfo) => {
        const root = testInfo.outputPath('upload');
        await Promise.all(collections.map(c => fs.mkdir(path.join(root, c), { recursive: true })));
        await Promise.all(files.map(file => fs.writeFile(path.join(root, file.key), file.body)));
        const page = await open(context, extensionId, []);

        const { traffic, stop } = watchTraffic(context);
        await pickFolder(page, path.join(root, 'album'));
        await expect(page.locator(sel.uploadProgressClose)).toHaveText('Close', { timeout: 60_000 });
        stop();

        expect.soft(pathsOf(traffic, 'MKCOL')).toEqual(collections.map(c => `/${c}`).sort());
        expect.soft(pathsOf(traffic, 'PUT')).toEqual(files.map(f => `/${f.key}`).sort());
        expect.soft(traffic.maxPutsOpen, 'uploads running at once').toBe(3);
        expect.soft(await readBack('')).toEqual(files.map(f => f.body));
    });

    /**
     * The copy queue already ran several at a time before uploads did, into the same folder
     * creation, so a folder pasted into a new place raced its own MKCOLs too.
     */
    test('copies a folder into another, each new folder made once, every file landed',
         async ({ context, extensionId }) => {
        const page = await open(context, extensionId, [
            { path: 'out/' },
            ...collections.map(c => ({ path: c })),
            ...files.map(f => ({ path: f.key, body: f.body })),
        ]);
        await expect(page.locator(VIEWS[0].nameCell('album'))).toBeVisible({ timeout: 20_000 });

        const { traffic, stop } = watchTraffic(context);
        await openRowMenu(page, 'album', 'Copy');
        await openRowMenu(page, 'out', 'Paste');
        // Several COPYs run at once, so wait for every file, not the last one sent.
        await expect.poll(() => readBack('out/').catch(() => null), { timeout: 60_000 })
            .toEqual(files.map(f => f.body));
        stop();

        // `out/` is there already, but nothing has told the connector so: one MKCOL, answered 405.
        expect.soft(pathsOf(traffic, 'MKCOL'))
            .toEqual(['out/', ...collections.map(c => `out/${c}`)].map(c => `/${c}`).sort());
        expect.soft(pathsOf(traffic, 'COPY'), 'one COPY per file').toHaveLength(files.length);
    });
});
