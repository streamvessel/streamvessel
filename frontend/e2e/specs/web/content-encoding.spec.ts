import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { test, expect, WebMockBackend, MOCK_CONNECTION } from '../../fixtures/web';
import { explorerRowByPath, explorerRowMenuByPath, sel } from '../../helpers/selectors';
import { expandFolder, openExplorerView, openFileRowKebab } from '../../helpers/explorer';
import { makeZip } from '../../helpers/zip';

/**
 * A .gz is often stored with `Content-Encoding: gzip` (`aws s3 cp --content-encoding gzip`), and
 * S3 answers every GET of it with that header. What the browser then does is the question, and only
 * a real response can answer it: a route-fulfilled one is synthesised past the network stack, where
 * the decoding happens, so the "bucket" here is a real HTTP server on another origin, serving
 * ranges and CORS as S3 does.
 *
 * The app leaves that decoding alone: a gzip-wrapped archive is read with a plain GET, and gunzipped
 * only if the bytes still are gzip.
 */

const TEXT = 'hello from inside the gz\n'.repeat(400);
const GZ = gzipSync(Buffer.from(TEXT));
const ZIP = makeZip([
    { name: 'docs/readme.txt', content: 'hello from inside the zip', deflate: true },
    { name: 'top.txt', content: 'top level' },
    { name: 'report.html', content: '<script>fetch("/be/api/ran-in-the-app")</script>' },
    { name: 'logo.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>fetch("/be/api/ran-in-the-app")</script></svg>' },
]);

let bucket: http.Server;
let bucketUrl: string;
/** The bucket the app added its CORS rule to: /no-cors/ then answers like any other path. */
let corsAddedTo = '';
/** Set, a read of a file's bytes (not its 30-byte zip header) keeps its last byte back until this resolves. */
let lastByte: Promise<void> | undefined;

/**
 * Every .gz is stored the way `--content-encoding gzip` stores it, except under /plain/; a .zip
 * is served as stored; and /no-cors/ answers like a bucket nobody applied CORS rules to.
 */
function serve(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url!, 'http://bucket');
    const body = url.pathname.endsWith('.zip') ? ZIP : GZ;
    const headers: Record<string, string> = {
        ...url.pathname.startsWith('/no-cors/') && !corsAddedTo ? {} : {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': '*',
        },
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="${url.pathname.split('/').pop()}"`,
    };
    if (!url.pathname.startsWith('/plain/') && body === GZ) {
        headers['Content-Encoding'] = 'gzip';
    }
    if (req.method === 'OPTIONS') {
        res.writeHead(204, headers).end();
        return;
    }
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (!range) {
        res.writeHead(200, { ...headers, 'Content-Length': String(body.length) }).end(body);
        return;
    }
    const start = range[1] === '' ? Math.max(0, body.length - Number(range[2])) : Number(range[1]);
    const end = range[1] === '' || range[2] === '' ? body.length - 1 : Math.min(Number(range[2]), body.length - 1);
    res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
        'Content-Length': String(end - start + 1),
    });
    const part = body.subarray(start, end + 1);
    if (!lastByte || part.length === 30) {
        res.end(part);
        return;
    }
    res.write(part.subarray(0, -1));
    void lastByte.then(() => res.end(part.subarray(-1)));
}

test.beforeAll(async () => {
    bucket = http.createServer(serve);
    await new Promise<void>(resolve => bucket.listen(0, '127.0.0.1', resolve));
    bucketUrl = `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`;
});

test.afterAll(() => new Promise<void>(resolve => bucket.close(() => resolve())));

test.describe('Content-Encoding: gzip in the browser (real responses, no app)', () => {

    test('decodes it on fetch and on download, and fails a ranged fetch outright', async ({ page }) => {
        await page.goto('/');
        const reading = await page.evaluate(async url => {
            const full = new Uint8Array(await (await fetch(url)).arrayBuffer());
            const ranged = await fetch(url, { headers: { Range: 'bytes=0-1' } })
                .then(r => r.arrayBuffer()).then(() => 'read', (e: Error) => `failed: ${e.message}`);
            return { fullLength: full.length, fullStartsAsGzip: full[0] === 0x1f && full[1] === 0x8b, ranged };
        }, `${bucketUrl}/logs/app.log.gz`);

        expect.soft(reading.fullStartsAsGzip, 'a plain fetch hands back the decoded text').toBe(false);
        expect.soft(reading.fullLength).toBe(TEXT.length);
        expect.soft(reading.ranged, 'a ranged read cannot be decoded, so it fails').toMatch(/^failed/);

        // The download a user gets from the app's link: same attachment header, same decoding.
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.evaluate(url => {
                const a = document.createElement('a');
                a.href = url;
                document.body.append(a);
                a.click();
            }, `${bucketUrl}/logs/app.log.gz`),
        ]);
        const saved = readFileSync((await download.path())!);
        expect.soft(saved, 'the saved app.log.gz holds the decoded text, not gzip').toHaveLength(TEXT.length);
    });
});

test.describe('archives browsed in the web app', () => {
    test.beforeEach(() => {
        corsAddedTo = '';
        lastByte = undefined;
    });

    const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'content-encoding' };
    const row = (key: string) => ({ bucket: 'mock-bucket', key, size: GZ.length, lastModified: '2026-01-01T00:00:00Z' });
    const dblclick = (page: Page, name: string) => page.locator(sel.feRow(name)).evaluate((el: HTMLElement) =>
        el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));

    /**
     * A bucket holding `key` in the folder `under`, whose presign points at the bucket server
     * under `folder`. The explorer opens on that folder.
     */
    async function openBucketWith(page: Page, mockBackend: WebMockBackend, key: string, folder: string, under = ''): Promise<void> {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['mock-bucket']);
        mockBackend.seedListing(connectionId, 'mock-bucket', '', [row(under || key)]);
        if (under) {
            mockBackend.seedListing(connectionId, 'mock-bucket', under, [row(`${under}${key}`)]);
        }
        await page.route(/\/be\/api\/s3\/object(\?|$)/, route => route.fulfill({
            json: { presignedLink: `${bucketUrl}/${folder}${new URL(route.request().url()).searchParams.get('key')}` },
        }));
        await page.goto(`/s3-explorer/${connectionId}`);
        await openExplorerView(page);
        if (under) {
            await expect(page.locator(sel.feRow(under.replace(/\/$/, '')))).toBeVisible({ timeout: 10_000 });
            await dblclick(page, under.replace(/\/$/, ''));
        }
        await expect(page.locator(sel.feRow(key))).toBeVisible({ timeout: 10_000 });
    }

    // A .gz holds one file, so it opens as that file: no folder of one to step through.
    for (const [label, key, folder] of [
        ['stored with Content-Encoding: gzip', 'encoded.log.gz', ''],
        ['stored plain', 'plain.log.gz', 'plain/'],
    ] as const) {
        test(`a double-click on a .gz ${label} shows it decompressed`, async ({ page, mockBackend }) => {
            await openBucketWith(page, mockBackend, key, folder);
            await dblclick(page, key);

            await expect(page.locator('.monaco-editor').first()).toContainText('hello from inside the gz', { timeout: 20_000 });
            await expect.soft(page.getByTestId('editor-readonly-banner')).toContainText('decompressed');
            await expect.soft(page.locator(sel.feBreadcrumb), 'never entered as a folder').not.toContainText(key);
        });
    }

    // A Cloudflare Logpush export: a .log.gz stored without the label.
    test('menu View on a .gz shows the log decompressed, read-only', async ({ page, mockBackend }) => {
        const key = '20261019T090633Z_20261019T090729Z_eec8b05f.log.gz';
        await openBucketWith(page, mockBackend, key, 'plain/');
        await openFileRowKebab(page, key);
        await page.getByRole('menuitem', { name: 'View', exact: true }).click();

        const editor = page.locator('.monaco-editor').first();
        await expect(editor).toContainText('hello from inside the gz', { timeout: 20_000 });
        // What is shown is not the stored object, so it cannot be saved back over it.
        await expect.soft(page.getByTestId('editor-readonly-banner')).toContainText('decompressed');
        await expect.soft(page.getByRole('button', { name: 'Allow edit' })).toBeHidden();
    });

    test('a zip has the parent row at its root and in its folders', async ({ page, mockBackend }) => {
        await openBucketWith(page, mockBackend, 'bundle.zip', '', 'logs/');
        const parent = page.getByTestId('file-list-parent');

        await dblclick(page, 'bundle.zip');
        await expect(page.locator(sel.feRow('docs'))).toBeVisible({ timeout: 10_000 });
        await expect(parent, 'at the archive root').toBeVisible();
        await dblclick(page, 'docs');
        await expect(page.locator(sel.feRow('readme.txt'))).toBeVisible({ timeout: 10_000 });
        await expect(parent, 'in a folder inside it').toBeVisible();

        await parent.dispatchEvent('dblclick');
        await expect(page.locator(sel.feRow('top.txt')), 'back at the archive root').toBeVisible();
        await parent.dispatchEvent('dblclick');
        await expect(page.locator(sel.feRow('bundle.zip')), 'back out of the archive').toBeVisible();
    });

    // A file read here has only an object URL to open, which is a page of the app's own origin: its
    // scripts would call the backend as the signed-in user.
    test('Open in new tab never runs a page or an SVG from inside an archive', async ({ page, context, mockBackend }) => {
        const calls: string[] = [];
        context.on('request', request => {
            if (request.url().includes('ran-in-the-app')) { calls.push(request.url()); }
        });
        await openBucketWith(page, mockBackend, 'bundle.zip', '');
        await dblclick(page, 'bundle.zip');

        for (const name of ['report.html', 'logo.svg']) {
            await dblclick(page, name);
            await expect(page.getByTestId('viewer-name')).toHaveText(name);
            await expect(page.getByTestId('viewer-download')).toBeVisible();
            await expect(page.getByTestId('viewer-open-tab'), `${name} gets no tab`).toHaveCount(0);
            await page.getByTestId('viewer-close').click();
            await expect(page.getByTestId('viewer-close')).toHaveCount(0);
        }

        await dblclick(page, 'top.txt');
        const opened = context.waitForEvent('page');
        await page.getByTestId('viewer-open-tab').click();
        await expect((await opened).locator('body'), 'a plain text file still opens').toHaveText('top level');
        expect(calls).toEqual([]);
    });

    test('Open in new tab shows a slow read with Cancel, and waits for a click once the first expired', async ({ page, context, mockBackend }) => {
        await openBucketWith(page, mockBackend, 'bundle.zip', '');
        await dblclick(page, 'bundle.zip');
        await dblclick(page, 'top.txt');
        await expect(page.locator('.monaco-editor').first()).toContainText('top level', { timeout: 20_000 });
        // The click's activation lasts about five seconds; the read below outlives it at once.
        await page.evaluate(() => Object.defineProperty(navigator, 'userActivation', { value: { isActive: false } }));
        const strip = page.getByTestId('viewer-opening');
        let finish = () => {};
        lastByte = new Promise(resolve => { finish = resolve; });

        await page.getByTestId('viewer-open-tab').click();
        await expect(strip).toContainText('top.txt');
        await expect.soft(page.getByTestId('viewer-opening-progress')).toContainText('8 B of 9 B (89%)');
        await page.getByTestId('viewer-opening-cancel').click();
        await expect(strip).toHaveCount(0);

        await page.getByTestId('viewer-open-tab').click();
        await expect(strip).toBeVisible();
        expect(context.pages(), 'no blank tab while it reads').toHaveLength(1);
        finish();
        const opened = context.waitForEvent('page');
        await page.getByTestId('viewer-opening-open').click();
        await expect((await opened).locator('body')).toHaveText('top level');
        await expect(strip).toHaveCount(0);
    });

    // The browser's own "Open image in new tab" opens whatever address the image has.
    test('an SVG inside an archive is drawn from an address with no origin', async ({ page, mockBackend }) => {
        await openBucketWith(page, mockBackend, 'bundle.zip', '');
        await dblclick(page, 'bundle.zip');
        await dblclick(page, 'logo.svg');

        await expect(page.locator('app-image-viewer img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
    });

    // The browser refuses the read, the probe and the backend agree it is CORS, and the
    // owner's fix adds the rule and opens the archive. The bucket here is real, so the refusal,
    // the no-cors probe and the read after the fix are the browser's own.
    test('a bucket without CORS rules offers the fix, which opens the archive', async ({ page, mockBackend }) => {
        await page.route(/\/be\/api\/s3\/object\/metadata(\?|$)/, route =>
            route.fulfill({ json: { metadata: [], userMetadata: [] } }));
        await page.route(/\/be\/api\/s3\/connections\/[^/?]+\/cors\?/, async (route, request) => {
            const bucketName = new URL(request.url()).searchParams.get('bucket')!;
            if (request.method() === 'POST') {
                corsAddedTo = bucketName;
            }
            await route.fulfill({ json: { bucket: bucketName, status: corsAddedTo ? 'CONFIGURED' : 'NOT_CONFIGURED', error: null } });
        });
        await openBucketWith(page, mockBackend, 'bundle.zip', 'no-cors/');
        await dblclick(page, 'bundle.zip');

        // Inline, inside the archive's breadcrumb, not the folder it sits in: the remedy, and the way back.
        const remedy = page.getByTestId('file-list-load-error');
        await expect(remedy).toContainText('Your browser blocked opening this archive', { timeout: 10_000 });
        await expect.soft(remedy).toContainText('has no CORS rule that lets');
        await expect.soft(page.locator(sel.feRow('bundle.zip')), 'the folder it came from').toBeHidden();
        await expect.soft(page.getByTestId('file-list-parent')).toBeVisible();

        await page.getByTestId('cors-remedy-allow').click();

        await expect(page.locator(sel.feRow('top.txt')), 'the archive, read after the fix').toBeVisible({ timeout: 15_000 });
        expect(corsAddedTo, 'the rule went to the one bucket').toBe('mock-bucket');
        await expect.soft(page.getByText('CORS rule added to mock-bucket')).toBeVisible();
    });

    // The tree-table browses the same archive in place: the row stays the zip and expands.
    test('the tree-table expands a zip and opens a file inside it', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['mock-bucket']);
        mockBackend.seedListing(connectionId, 'mock-bucket', '', [row('bundle.zip')]);
        await page.route(/\/be\/api\/s3\/object(\?|$)/, route => route.fulfill({
            json: { presignedLink: `${bucketUrl}/${new URL(route.request().url()).searchParams.get('key')}` },
        }));
        await page.goto(`/s3-explorer/${connectionId}`);
        await expect(page.locator(explorerRowByPath('bundle.zip'))).toBeVisible({ timeout: 10_000 });

        await expandFolder(page, 'bundle.zip');
        await expect(page.locator(explorerRowByPath('bundle.zip/top.txt'))).toBeVisible({ timeout: 10_000 });
        await expandFolder(page, 'bundle.zip/docs');
        await expect(page.locator(explorerRowByPath('bundle.zip/docs/readme.txt'))).toBeVisible({ timeout: 10_000 });

        await page.locator(explorerRowMenuByPath('bundle.zip/docs/readme.txt')).click();
        await page.getByRole('menuitem', { name: 'View' }).click();
        await expect(page.locator('.monaco-editor').first()).toContainText('hello from inside the zip', { timeout: 20_000 });

        // Reopened as it was left, on the archive's own row: the restore runs before the root
        // is listed, and must not leave a second bundle.zip beside it.
        await page.reload();
        await expect(page.locator(explorerRowByPath('bundle.zip/docs/readme.txt'))).toBeVisible({ timeout: 10_000 });
        await expect(page.locator(explorerRowByPath('bundle.zip'))).toHaveCount(1);
    });
});
