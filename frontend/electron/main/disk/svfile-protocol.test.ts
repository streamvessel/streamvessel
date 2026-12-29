import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import { ReadTokens } from './read-tokens';
import { rangeOf } from './disk-reads';
import { svfileResponse } from './svfile-protocol';
import { readInProcess } from './node-ports.test';

describe('svfile:', () => {
    let dir: string;
    const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'sv-svfile-'));
        await writeFile(path.join(dir, 'clip.webm'), body);
        await mkdir(path.join(dir, 'folder'));
    });
    after(() => rm(dir, { recursive: true, force: true }));

    const serve = (tokens: ReadTokens, url: string, init?: RequestInit) =>
        // Security: the test mints every token itself, for fixture paths under its temporary folder.
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        svfileResponse(new Request(url, init), { tokens, locate: f => path.join(dir, f.relPath), read: readInProcess });

    it('answers a Range 206 with the span, and the headers a cross-origin page may read', async () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, { rootId: 'home', relPath: 'clip.webm' }, 'viewer');
        const response = await serve(tokens, url, { headers: { Range: 'bytes=100-199' } });
        assert.equal(response.status, 206);
        assert.equal(response.headers.get('Content-Range'), 'bytes 100-199/1000');
        assert.equal(response.headers.get('Content-Length'), '100');
        assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
        assert.equal(response.headers.get('Content-Type'), 'video/webm');
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
        assert.equal(response.headers.get('Access-Control-Expose-Headers'), 'Content-Range, Content-Length, Accept-Ranges');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), body.subarray(100, 200));
    });

    it('answers the whole file 200 without a Range, and 416 for a span past its end', async () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, { rootId: 'home', relPath: 'clip.webm' }, 'viewer');
        const whole = await serve(tokens, url);
        assert.equal(whole.status, 200);
        assert.equal((await whole.arrayBuffer()).byteLength, 1000);
        const past = await serve(tokens, url, { headers: { Range: 'bytes=5000-' } });
        assert.equal(past.status, 416);
        assert.equal(past.headers.get('Content-Range'), 'bytes */1000');
    });

    it('answers 404 for a token never minted, a folder, or a file that has gone', async () => {
        const tokens = new ReadTokens();
        assert.equal((await serve(tokens, 'svfile://r/AAAAAAAAAAAAAAAAAAAAAA')).status, 404);
        const folder = tokens.mint(1, { rootId: 'home', relPath: 'folder' }, 'viewer');
        assert.equal((await serve(tokens, folder)).status, 404);
        const gone = tokens.mint(1, { rootId: 'home', relPath: 'gone.txt' }, 'viewer');
        const answer = await serve(tokens, gone);
        assert.equal(answer.status, 404);
        assert.equal(answer.headers.get('Access-Control-Allow-Origin'), '*');
    });

    // A file the user may not read answers 403 before any byte, not a dropped connection.
    // Root reads every file whatever its mode, so the check needs an ordinary user.
    it('answers 403 for a file it may not open', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, async () => {
        await writeFile(path.join(dir, 'secret.txt'), 'no');
        await chmod(path.join(dir, 'secret.txt'), 0o000);
        const tokens = new ReadTokens();
        const answer = await serve(tokens, tokens.mint(1, { rootId: 'home', relPath: 'secret.txt' }, 'fetch'));
        assert.equal(answer.status, 403);
        assert.equal(tokens.count(1), 0, 'spent all the same');
    });

    it('revokes a one-fetch token when its response has been read', async () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, { rootId: 'home', relPath: 'clip.webm' }, 'fetch');
        const response = await serve(tokens, url, { headers: { Range: 'bytes=0-9' } });
        assert.equal((await serve(tokens, url)).status, 404, 'refused while the first is served');
        await response.arrayBuffer();
        assert.equal(tokens.count(1), 0);
        assert.equal((await serve(tokens, url)).status, 404);
    });

    it('revokes a one-fetch token whose response was cancelled, or answered with no body', async () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, { rootId: 'home', relPath: 'clip.webm' }, 'fetch');
        const response = await serve(tokens, url);
        await response.body!.cancel();
        assert.equal(tokens.count(1), 0);
        const missing = tokens.mint(1, { rootId: 'home', relPath: 'gone.txt' }, 'fetch');
        await serve(tokens, missing);
        assert.equal(tokens.count(1), 0);
    });

    it('reads one span, and serves no other unit or several spans as a range', () => {
        assert.deepEqual(rangeOf('bytes=0-0', 10), { start: 0, end: 0 });
        assert.deepEqual(rangeOf('bytes=5-', 10), { start: 5, end: 9 });
        assert.deepEqual(rangeOf('bytes=-3', 10), { start: 7, end: 9 });
        assert.deepEqual(rangeOf('bytes=8-100', 10), { start: 8, end: 9 });
        assert.equal(rangeOf(null, 10), 'whole');
        assert.equal(rangeOf('bytes=0-1,3-4', 10), 'whole');
        assert.equal(rangeOf('items=0-1', 10), 'whole');
        assert.equal(rangeOf('bytes=10-', 10), 'unsatisfiable');
        assert.equal(rangeOf('bytes=5-2', 10), 'unsatisfiable');
        assert.equal(rangeOf('bytes=-0', 10), 'unsatisfiable');
    });

    it('refuses a method other than GET and HEAD', async () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, { rootId: 'home', relPath: 'clip.webm' }, 'viewer');
        assert.equal((await serve(tokens, url, { method: 'PUT', body: 'x' })).status, 405);
        const head = await serve(tokens, url, { method: 'HEAD' });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('Content-Length'), '1000');
    });

    it('answers 500, and spends the token, when the disk process cannot be reached', async () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, { rootId: 'home', relPath: 'clip.webm' }, 'fetch');
        const answer = await svfileResponse(new Request(url), {
            tokens, locate: () => '/anywhere', read: () => Promise.reject(new Error('[ERESTARTED] gone')),
        });
        assert.equal(answer.status, 500);
        assert.equal(tokens.count(1), 0);
    });

    it('reads a file larger than one chunk whole and in order', async () => {
        const big = randomBytes(3 * 1024 * 1024 + 17);
        await writeFile(path.join(dir, 'big.bin'), big);
        const tokens = new ReadTokens();
        const response = await serve(tokens, tokens.mint(1, { rootId: 'home', relPath: 'big.bin' }, 'fetch'));
        assert.equal(response.status, 200);
        assert.ok(Buffer.from(await response.arrayBuffer()).equals(big));
        assert.equal(tokens.count(1), 0);
    });
});
