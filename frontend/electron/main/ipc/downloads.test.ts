import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { Channels } from '../../shared/ipc-channels';
import { DownloadFetch, numberedName, registerDownloadsHandlers, safeSegment, targetPath } from './downloads';

class FakeIpcMain {
    handlers = new Map<string, (...args: any[]) => any>();
    handle(channel: string, fn: (...args: any[]) => any) { this.handlers.set(channel, fn); }
    async invoke(channel: string, ...args: any[]) { return this.handlers.get(channel)!({}, ...args); }
}

function bodyOf(...chunks: Array<string | Error>): ReadableStream<Uint8Array> {
    return new ReadableStream({
        start(controller) {
            for (const chunk of chunks) {
                if (chunk instanceof Error) {
                    controller.error(chunk);
                    return;
                }
                controller.enqueue(new TextEncoder().encode(chunk));
            }
            controller.close();
        },
    });
}

describe('safeSegment', () => {
    it('replaces what Windows refuses and trims trailing dots and spaces', () => {
        assert.equal(safeSegment('a:b*c?.txt. '), 'a_b_c_.txt');
        assert.equal(safeSegment('...'), 'download');
    });

    it('prefixes a device name, with or without an extension', () => {
        assert.equal(safeSegment('CON'), '_CON');
        assert.equal(safeSegment('lpt1.txt'), '_lpt1.txt');
        assert.equal(safeSegment('console.log'), 'console.log');
    });

    it('refuses an empty segment and the two relative ones', () => {
        for (const segment of ['', '.', '..']) {
            assert.throws(() => safeSegment(segment), /Refusing/);
        }
    });
});

describe('targetPath', () => {
    const root = path.resolve('/downloads');

    it('lays a relative path out under the root', () => {
        assert.equal(targetPath(root, 'photos/2024/b.jpg'), path.join(root, 'photos', '2024', 'b.jpg'));
    });

    it('refuses a path that climbs out or is absolute', () => {
        assert.throws(() => targetPath(root, '../etc/passwd'), /Refusing/);
        assert.throws(() => targetPath(root, '/etc/passwd'), /Refusing/);
    });

    it('keeps a backslash from acting as a separator', () => {
        assert.equal(targetPath(root, '..\\..\\x'), path.join(root, '.._.._x'));
    });
});

describe('numberedName', () => {
    it('numbers before the extension, as Chrome does', () => {
        assert.equal(numberedName('photo.jpg', 0), 'photo.jpg');
        assert.equal(numberedName('photo.jpg', 2), 'photo (2).jpg');
        assert.equal(numberedName('README', 1), 'README (1)');
    });
});

describe('registerDownloadsHandlers', () => {
    let ipcMain: FakeIpcMain;
    let root: string;
    let fetched: string[];

    beforeEach(async () => {
        ipcMain = new FakeIpcMain();
        root = await mkdtemp(path.join(os.tmpdir(), 'sv-downloads-'));
        fetched = [];
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    function register(fetchImpl: DownloadFetch): void {
        registerDownloadsHandlers(ipcMain, () => root, async (url) => {
            fetched.push(url);
            return fetchImpl(url);
        });
    }

    const save = (source: string | Uint8Array, relPath: string) => ipcMain.invoke(Channels.DownloadsSave, source, relPath);

    it('fetches a link into its folder, making the folders on the way', async () => {
        register(async () => ({ ok: true, status: 200, body: bodyOf('hel', 'lo') }));
        await save('https://bucket.example/a.txt', 'photos/2024/a.txt');
        assert.equal(await readFile(path.join(root, 'photos', '2024', 'a.txt'), 'utf8'), 'hello');
        assert.deepEqual(fetched, ['https://bucket.example/a.txt']);
    });

    it('writes bytes it is handed, without fetching', async () => {
        register(async () => { throw new Error('no fetch expected'); });
        await save(new TextEncoder().encode('bytes'), 'a.txt');
        assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'bytes');
    });

    it('keeps a file already there and numbers the new one, also for two at once', async () => {
        await writeFile(path.join(root, 'a.txt'), 'old');
        register(async () => ({ ok: true, status: 200, body: bodyOf('new') }));
        await Promise.all([save('https://x.example/1', 'a.txt'), save('https://x.example/2', 'a.txt')]);
        assert.deepEqual((await readdir(root)).sort(), ['a (1).txt', 'a (2).txt', 'a.txt']);
        assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'old');
    });

    it('refuses a link that is not http or https, before fetching', async () => {
        register(async () => ({ ok: true, status: 200, body: bodyOf('x') }));
        await assert.rejects(save('file:///etc/passwd', 'a.txt'), /not an http or https link/);
        await assert.rejects(save('blob:file:///abc', 'a.txt'), /not an http or https link/);
        assert.deepEqual(fetched, []);
    });

    it('refuses a path outside the folder, before fetching', async () => {
        register(async () => ({ ok: true, status: 200, body: bodyOf('x') }));
        await assert.rejects(save('https://x.example/a', '../a.txt'), /Refusing/);
        assert.deepEqual(fetched, []);
    });

    it('rejects on an HTTP error and writes nothing', async () => {
        register(async () => ({ ok: false, status: 403, body: bodyOf('denied') }));
        await assert.rejects(save('https://x.example/a', 'a.txt'), /HTTP 403/);
        assert.deepEqual(await readdir(root), []);
    });

    it('removes a file the transfer broke off', async () => {
        register(async () => ({ ok: true, status: 200, body: bodyOf('half', new Error('reset')) }));
        await assert.rejects(save('https://x.example/a', 'a.txt'), /reset/);
        assert.deepEqual(await readdir(root), []);
    });
});
