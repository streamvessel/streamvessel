import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { test, expect, type Page } from '@playwright/test';

/**
 * Holds Chromium to what `BrowserReadCorsService.probe` relies on, on a real network stack:
 * a no-cors fetch drops `Range` and answers opaquely, aborting it stops the transfer, and an object
 * stored with a `Content-Encoding` answers normally. Both servers are local, on different origins.
 */
const OBJECT_BYTES = 8 * 1024 * 1024;

interface Seen { path: string; range: string | null; mode: string | undefined; sent: number; closed: boolean }

test.describe('the no-cors probe', () => {
    let bucket: http.Server;
    let app: http.Server;
    let bucketUrl: string;
    let appUrl: string;
    const seen: Seen[] = [];

    test.beforeAll(async () => {
        const plain = Buffer.alloc(OBJECT_BYTES, 65);
        const gzipped = gzipSync(Buffer.from('hello world '.repeat(10_000)));
        bucket = http.createServer((req, res) => {
            const entry: Seen = {
                path: req.url ?? '', range: req.headers['range'] ?? null, mode: req.headers['sec-fetch-mode'] as string,
                sent: 0, closed: false,
            };
            seen.push(entry);
            const gz = entry.path.startsWith('/gz');
            let body = gz ? gzipped : plain;
            const headers: Record<string, string | number> = { 'Content-Type': 'application/json', 'Accept-Ranges': 'bytes' };
            if (gz) { headers['Content-Encoding'] = 'gzip'; }
            let status = 200;
            const range = entry.range && /bytes=(\d+)-(\d+)/.exec(entry.range);
            if (range) {
                const [start, end] = [Number(range[1]), Number(range[2])];
                headers['Content-Range'] = `bytes ${start}-${end}/${body.length}`;
                body = body.subarray(start, end + 1);
                status = 206;
            }
            headers['Content-Length'] = body.length;
            res.writeHead(status, headers);
            res.on('close', () => { entry.closed = true; });
            // Written a chunk at a time, so an aborted read shows as bytes never sent.
            let offset = 0;
            const pump = (): void => {
                if (res.destroyed) { return; }
                if (offset >= body.length) { res.end(); return; }
                const chunk = body.subarray(offset, offset + 64 * 1024);
                offset += chunk.length;
                entry.sent = offset;
                res.write(chunk, () => setTimeout(pump, 5));
            };
            pump();
        });
        app = http.createServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<!doctype html><title>app</title>');
        });
        await new Promise<void>(resolve => bucket.listen(0, '127.0.0.1', resolve));
        await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
        bucketUrl = `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`;
        // `localhost` against the bucket's `127.0.0.1`: two origins.
        appUrl = `http://localhost:${(app.address() as AddressInfo).port}`;
    });

    test.beforeEach(async ({ page }) => {
        await page.goto(appUrl);
        seen.length = 0;
    });

    test.afterAll(async () => {
        bucket.closeAllConnections();
        await new Promise(resolve => bucket.close(resolve));
        await new Promise(resolve => app.close(resolve));
    });

    /** The probe as the app makes it: no-cors, aborted once the headers are in. */
    const probe = (page: Page, url: string) => page.evaluate(async target => {
        const abort = new AbortController();
        try {
            const response = await fetch(target, {
                mode: 'no-cors', credentials: 'omit', cache: 'no-store', signal: abort.signal,
                headers: { Range: 'bytes=0-0' },
            });
            abort.abort();
            return { ok: true, type: response.type };
        } catch (error) {
            return { ok: false, type: (error as Error).name };
        }
    }, url);

    test('a CORS read without the rule fails as the bare TypeError the app sees', async ({ page }) => {
        const result = await page.evaluate(async target => {
            try {
                await fetch(target, { headers: { Range: 'bytes=0-0' } });
                return 'read';
            } catch (error) {
                return (error as Error).name;
            }
        }, `${bucketUrl}/plain`);

        expect(result).toBe('TypeError');
    });

    test('drops Range, answers opaquely whatever the type, and stops the transfer when aborted', async ({ page }) => {
        // Opaque Response Blocking still resolves a JSON body opaquely rather than failing the fetch.
        expect(await probe(page, `${bucketUrl}/plain`)).toEqual({ ok: true, type: 'opaque' });
        await expect.poll(() => seen[0]?.closed).toBe(true);
        // If this ever reads 'bytes=0-0', Chromium has started sending Range on a no-cors request
        // and the probe could ask for one byte instead of aborting.
        expect.soft(seen[0].range).toBeNull();
        expect.soft(seen[0].mode).toBe('no-cors');
        expect.soft(seen[0].sent).toBeLessThan(OBJECT_BYTES / 4);
    });

    test('answers for an object stored with a Content-Encoding, so the probe cannot see the encoding', async ({ page }) => {
        expect(await probe(page, `${bucketUrl}/gz`)).toEqual({ ok: true, type: 'opaque' });
    });

    test('fails when nothing answers', async ({ page }) => {
        const closed = http.createServer();
        await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
        const port = (closed.address() as AddressInfo).port;
        await new Promise(resolve => closed.close(resolve));
        expect(await probe(page, `http://127.0.0.1:${port}/x`)).toEqual({ ok: false, type: 'TypeError' });
    });
});
