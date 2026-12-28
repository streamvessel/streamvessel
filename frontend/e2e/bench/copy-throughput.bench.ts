import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, type WebMockBackend } from '../fixtures/web';
import { sel, explorerRowByPath, explorerRowMenuByPath, rowByName } from '../helpers/selectors';

/**
 * Times a web copy of a folder of small files between two account connections, from Paste to the
 * last object landing, and checks every object landed.
 *
 * The web build relays each object through the page: a backend call signs the source's GET and the
 * destination's PUT (relay-links), then the page reads and writes the bytes. With no Docker there is
 * no backend or MiniStack, so both are stood in for:
 *
 * - Each bucket is a local HTTP server on a port of its own, on real sockets, so Chrome's limit of 6
 *   connections per host applies as it would to two buckets. Every answer, the CORS preflight
 *   included, waits `latencyMs`, which stands for the round trip to the bucket. Each URL is new, so
 *   every GET and PUT is preflighted, as against a real bucket.
 * - The relay-links routes are answered from the page after the round trip to the backend
 *   (`latencyMs`) plus one source read per 8 objects (`headMs`), as the server reads 8 sources at once.
 *   `batch=off` answers the batch route 404, so each object takes the single route.
 *
 * COPY_BENCH_CASES overrides the cases: `files x bytes @ latencyMs / headMs`, comma-separated,
 * e.g. `300x1024@50/20`. COPY_BENCH_BATCH picks `on`, `off` or `both` (the default).
 *
 * How many objects run at once is a constant of the build (the copy queue's
 * SMALL_OBJECT_COPY_CONCURRENCY for these, objects of at most 1 MiB): to compare two values, run
 * against each build. `ng serve` rebuilds on the edit.
 */
type BenchCase = { files: number; bytes: number; latencyMs: number; headMs: number };

const DEFAULT_CASES = '300x1024@50/20';
const RELAYS_IN_FLIGHT = 8;

function parseCases(spec: string): BenchCase[] {
    return spec.split(',').map(entry => {
        const match = /^\s*(\d+)x(\d+)@(\d+)\/(\d+)\s*$/.exec(entry);
        if (!match) {
            throw new Error(`COPY_BENCH_CASES entry "${entry}" is not files x bytes @ latencyMs / headMs`);
        }
        return { files: Number(match[1]), bytes: Number(match[2]), latencyMs: Number(match[3]), headMs: Number(match[4]) };
    });
}

const cases = parseCases(process.env['COPY_BENCH_CASES'] ?? DEFAULT_CASES);
const batchModes = { on: [true], off: [false], both: [false, true] }[process.env['COPY_BENCH_BATCH'] ?? 'both'];
if (!batchModes) {
    throw new Error('COPY_BENCH_BATCH is on, off or both');
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A bucket on a port of its own: GET answers a range of `bytes` x's, PUT counts what landed. */
class FakeBucket {
    readonly landed = new Set<string>();
    private server: Server;
    port = 0;

    constructor(private readonly latencyMs: number, private readonly bytes: number) {
        this.server = createServer((request, response) => void this.answer(request, response));
    }

    async start(): Promise<void> {
        await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.port = (this.server.address() as AddressInfo).port;
    }

    stop(): Promise<void> {
        this.server.closeAllConnections();
        return new Promise(resolve => this.server.close(() => resolve()));
    }

    url(key: string): string {
        return `http://127.0.0.1:${this.port}/${encodeURIComponent(key)}`;
    }

    private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const body: Buffer[] = [];
        for await (const chunk of request) {
            body.push(chunk as Buffer);
        }
        await delay(this.latencyMs);
        const cors = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, PUT, HEAD',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Expose-Headers': 'ETag',
        };
        if (request.method === 'OPTIONS') {
            response.writeHead(204, cors).end();
            return;
        }
        if (request.method === 'PUT') {
            this.landed.add(decodeURIComponent((request.url ?? '/').slice(1)));
            response.writeHead(200, { ...cors, ETag: '"put"' }).end();
            return;
        }
        const range = /bytes=(\d+)-(\d+)/.exec(request.headers.range ?? '');
        const start = range ? Number(range[1]) : 0;
        const end = range ? Number(range[2]) + 1 : this.bytes;
        response.writeHead(range ? 206 : 200, { ...cors, ETag: '"src"', 'Content-Type': 'text/plain' })
            .end('x'.repeat(end - start));
    }
}

function seed(mock: WebMockBackend, files: number, bytes: number): string[] {
    mock.seedConnection({ connectionId: 'from', connectionName: 'Source bucket', type: 'cloud' });
    mock.seedConnection({ connectionId: 'to', connectionName: 'Destination bucket', type: 'cloud' });
    mock.setBuckets('from', ['source']);
    mock.setBuckets('to', ['destination']);
    const keys = Array.from({ length: files }, (_, i) => `folder/bench-${String(i).padStart(5, '0')}.txt`);
    mock.seedBucketKeys('from', 'source', keys.map(key => ({ key, size: bytes })));
    mock.seedBucketKeys('to', 'destination', ['inbox/']);
    return keys;
}

test.describe('Copy throughput between two account connections (web)', () => {
    for (const { files, bytes, latencyMs, headMs } of cases) {
        for (const batched of batchModes) {
            const label = `${files} files of ${bytes} B at ${latencyMs} ms, ${headMs} ms a source read, batch ${batched ? 'on' : 'off'}`;

            test(label, async ({ page, mockBackend }, testInfo) => {
                const source = new FakeBucket(latencyMs, bytes);
                const destination = new FakeBucket(latencyMs, bytes);
                await source.start();
                await destination.start();
                try {
                    const keys = seed(mockBackend, files, bytes);
                    let backendCalls = 0;
                    const links = (sourceKey: string, key: string) => ({
                        metadata: {
                            metadata: [
                                { key: 'Content-Type', value: 'text/plain' },
                                { key: 'Content-Length', value: bytes },
                                { key: 'ETag', value: '"src"' },
                            ],
                            userMetadata: [],
                        },
                        sourceUrl: source.url(sourceKey),
                        upload: { url: destination.url(key), headers: { 'content-type': 'text/plain' }, permission: 'FULL' },
                    });
                    await page.route(/\/be\/api\/s3\/object\/relay-links\/batch/, async route => {
                        backendCalls++;
                        if (!batched) {
                            await delay(latencyMs);
                            await route.fulfill({ status: 404, body: '' });
                            return;
                        }
                        const { objects } = route.request().postDataJSON() as { objects: { sourceKey: string; key: string }[] };
                        await delay(latencyMs + Math.ceil(objects.length / RELAYS_IN_FLIGHT) * headMs);
                        await route.fulfill({
                            contentType: 'application/json',
                            body: JSON.stringify({
                                relays: objects.map(o => ({ ...o, links: links(o.sourceKey, o.key) })),
                                expiresInMinutes: 60,
                            }),
                        });
                    });
                    await page.route(/\/be\/api\/s3\/object\/relay-links(\?|$)/, async route => {
                        backendCalls++;
                        const url = new URL(route.request().url());
                        await delay(latencyMs + headMs);
                        await route.fulfill({
                            contentType: 'application/json',
                            body: JSON.stringify(links(url.searchParams.get('sourceKey') ?? '', url.searchParams.get('key') ?? '')),
                        });
                    });

                    await page.goto('/');
                    await page.locator(`${rowByName('Source bucket')} ${sel.connectionRowOpen}`).click();
                    await expect(page.locator(explorerRowByPath('folder'))).toBeVisible({ timeout: 30_000 });
                    await page.locator(explorerRowMenuByPath('folder')).dispatchEvent('click');
                    await page.getByRole('menuitem', { name: 'Copy' }).click();
                    await page.goBack();
                    await page.locator(`${rowByName('Destination bucket')} ${sel.connectionRowOpen}`).click();
                    await expect(page.locator(explorerRowByPath('inbox'))).toBeVisible({ timeout: 30_000 });
                    await page.locator(explorerRowMenuByPath('inbox')).dispatchEvent('click');

                    const started = Date.now();
                    let firstLanded = 0;
                    await page.getByRole('menuitem', { name: 'Paste' }).click();
                    await expect.poll(() => {
                        if (!firstLanded && destination.landed.size > 0) {
                            firstLanded = Date.now();
                        }
                        return destination.landed.size;
                    }, { timeout: testInfo.timeout, intervals: [50] }).toBe(files);
                    const seconds = (Date.now() - started) / 1000;

                    expect([...destination.landed].sort()).toEqual(keys.map(key => `inbox/${key}`));
                    const result = {
                        files, bytes, latencyMs, headMs, batched, backendCalls, seconds,
                        firstObjectSeconds: (firstLanded - started) / 1000,
                        filesPerSecond: Math.round(files / seconds * 10) / 10,
                    };
                    testInfo.annotations.push({ type: 'copy-bench', description: JSON.stringify(result) });
                    console.log(`COPY_BENCH ${JSON.stringify(result)}`);
                } finally {
                    await source.stop();
                    await destination.stop();
                }
            });
        }
    }
});
