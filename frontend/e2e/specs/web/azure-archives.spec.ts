import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { test, expect, WebMockBackend } from '../../fixtures/web';
import { explorerRowByPath, explorerRowMenuByPath, sel } from '../../helpers/selectors';
import { expandFolder, openExplorerView } from '../../helpers/explorer';
import { makeTar } from '../../helpers/tar';
import { makeZip } from '../../helpers/zip';

/**
 * A zip and a tar on an account's Azure connection open as folders, in both views. The container is a
 * real HTTP server on another origin that serves ranges as Azure does: `bytes=-N` is no range Azure
 * knows, so it gets the whole blob, which the app must not take for the end of one.
 */
const ENTRIES = [
    { name: 'docs/readme.txt', content: 'hello from inside the archive' },
    { name: 'top.txt', content: 'top level' },
];
const BLOBS: Record<string, Buffer> = { 'bundle.zip': makeZip(ENTRIES), 'bundle.tar': makeTar(ENTRIES) };
const ETAG = '"0x8DE0000000000AA"';

let container: http.Server;
let containerUrl: string;
let ranges: string[];

function serve(req: http.IncomingMessage, res: http.ServerResponse): void {
    const body = BLOBS[decodeURIComponent(new URL(req.url!, 'http://container').pathname.slice(1))];
    const headers = {
        'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] ?? '*',
        'Access-Control-Expose-Headers': 'ETag, Content-Range', ETag: ETAG,
    };
    if (req.method === 'OPTIONS') {
        res.writeHead(200, headers).end();
        return;
    }
    if (req.headers['if-match'] && req.headers['if-match'] !== ETAG) {
        res.writeHead(412, headers).end();
        return;
    }
    const asked = req.headers.range;
    if (asked) { ranges.push(asked); }
    const span = /^bytes=(\d+)-(\d+)$/.exec(asked ?? '');
    if (!span) {
        res.writeHead(200, { ...headers, 'Content-Length': body.length }).end(body);
        return;
    }
    const part = body.subarray(Number(span[1]), Number(span[2]) + 1);
    res.writeHead(206, {
        ...headers, 'Content-Length': part.length,
        'Content-Range': `bytes ${span[1]}-${Number(span[1]) + part.length - 1}/${body.length}`,
    }).end(part);
}

test.beforeAll(async () => {
    container = http.createServer(serve);
    await new Promise<void>(resolve => container.listen(0, '127.0.0.1', resolve));
    containerUrl = `http://127.0.0.1:${(container.address() as AddressInfo).port}`;
});

test.afterAll(() => new Promise<void>(resolve => container.close(() => resolve())));

test.beforeEach(async ({ page, mockBackend }) => {
    ranges = [];
    await openContainer(page, mockBackend);
});

async function openContainer(page: Page, mockBackend: WebMockBackend): Promise<void> {
    const connectionId = mockBackend.seedConnection({
        connectionName: 'azure', connector: 'azure', accessKey: 'acct', type: 'cloud',
        serviceEndpoint: 'https://acct.blob.example.test',
    }).connectionId!;
    mockBackend.setBuckets(connectionId, ['logs']);
    const rows = Object.entries(BLOBS).map(([key, body]) =>
        ({ bucket: 'logs', key, size: body.length, lastModified: '2026-01-01T00:00:00Z' }));
    mockBackend.seedListing(connectionId, 'logs', '', rows);
    await page.route(/\/be\/api\/s3\/connections\/[^/?]+\/item(\?|$)/, route => {
        const found = rows.find(row => row.key === new URL(route.request().url()).searchParams.get('key'));
        return route.fulfill({ json: found ? { exists: true, isFolder: false, size: found.size } : { exists: false } });
    });
    await page.route(/\/be\/api\/s3\/object(\?|$)/, route => route.fulfill({
        json: { presignedLink: `${containerUrl}/${new URL(route.request().url()).searchParams.get('key')}` },
    }));
    await page.goto(`/s3-explorer/${connectionId}`);
}

const dblclick = (page: Page, name: string) => page.locator(sel.feRow(name)).dispatchEvent('dblclick');

for (const archive of Object.keys(BLOBS)) {
    test(`${archive} opens as a read-only folder in the two-pane view`, async ({ page }) => {
        await openExplorerView(page);
        await expect(page.locator(sel.feActionUpload)).toBeVisible();
        await dblclick(page, archive);

        await expect(page.locator(sel.feRow('top.txt'))).toBeVisible({ timeout: 10_000 });
        await expect.soft(page.locator('[data-testid^="breadcrumb-archive-readonly-"]')).toHaveText('Read-only');
        await expect.soft(page.locator(sel.feActionUpload)).toHaveCount(0);

        await dblclick(page, 'docs');
        await dblclick(page, 'readme.txt');
        await expect(page.locator('.monaco-editor').first()).toContainText('hello from inside the archive', { timeout: 20_000 });
        expect(ranges.filter(range => range.startsWith('bytes=-'))).toEqual([]);
    });

    test(`${archive} expands in the tree-table, and a file inside downloads`, async ({ page }) => {
        await expect(page.locator(explorerRowByPath(archive))).toBeVisible({ timeout: 10_000 });
        await expandFolder(page, archive);
        await expandFolder(page, `${archive}/docs`);
        await expect(page.locator(explorerRowByPath(`${archive}/docs/readme.txt`))).toBeVisible({ timeout: 10_000 });

        await page.locator(explorerRowMenuByPath(`${archive}/docs/readme.txt`)).click();
        const download = page.waitForEvent('download');
        await page.getByRole('menuitem', { name: 'Download' }).click();
        const chunks: Buffer[] = [];
        for await (const chunk of await (await download).createReadStream()) { chunks.push(chunk as Buffer); }
        expect(Buffer.concat(chunks).toString()).toBe('hello from inside the archive');
    });
}
