import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { Channels } from '../../shared/ipc-channels';
import { defaultAppName } from '../../../src/app/sv/storage-manager/common/file-types';
import { clearOpenedCopies, DEFAULT_APP_EXTENSIONS, registerDefaultAppHandlers } from './default-app';

describe('default-app:open', () => {
    let base: string;
    let root: string;
    let opened: string[];
    let answer: string;
    let open: (source: unknown, name: unknown) => Promise<void>;
    let cancel: (id: string) => void;
    let sent: unknown[][];
    let body: () => ReadableStream<Uint8Array>;

    beforeEach(async () => {
        base = await mkdtemp(path.join(os.tmpdir(), 'sv-open-'));
        root = path.join(base, 'opened');
        opened = [];
        answer = '';
        sent = [];
        body = () => new Response('fetched').body!;
        const sender = { send: (...args: unknown[]) => { sent.push(args); }, isDestroyed: () => false };
        registerDefaultAppHandlers(
            {
                handle: (channel, fn) => { assert.equal(channel, Channels.DefaultAppOpen); open = (...args) => fn({ sender }, 'copy-1', ...args); },
                on: (channel, fn) => { assert.equal(channel, Channels.DefaultAppCancel); cancel = id => fn({}, id); },
            },
            root,
            async () => ({ ok: true, status: 200, body: body() }),
            async file => { opened.push(file); return answer; });
    });

    afterEach(() => rm(base, { recursive: true, force: true }));

    it('opens a read-only copy of the bytes, under the file\'s own name', async () => {
        await open(new TextEncoder().encode('bytes'), 'Photo.PNG');
        assert.equal(opened.length, 1);
        assert.equal(path.basename(opened[0]), 'Photo.PNG');
        assert.ok(opened[0].startsWith(root + path.sep));
        assert.equal(await readFile(opened[0], 'utf8'), 'bytes');
        assert.equal((await stat(opened[0])).mode & 0o222, 0);
    });

    it('fetches a link, and gives two files of one name a copy each', async () => {
        await open('https://bucket.example/a.pdf', 'a.pdf');
        await open('https://bucket.example/b/a.pdf', 'a.pdf');
        assert.equal(new Set(opened).size, 2);
        assert.deepEqual(opened.map(file => path.basename(file)), ['a.pdf', 'a.pdf']);
        assert.equal(await readFile(opened[0], 'utf8'), 'fetched');
    });

    it('refuses every other type, writing and opening nothing', async () => {
        for (const name of ['a.exe', 'a.png.exe', 'a.html', 'a.svg', 'a.lnk', 'a.csv', 'a.docx', 'a.exe. ', 'README', '.png', '..', undefined]) {
            await assert.rejects(open(new Uint8Array([1]), name), /Refusing/, String(name));
        }
        assert.deepEqual(opened, []);
        await assert.rejects(readdir(root), /ENOENT/);
    });

    it('keeps a name from leaving its folder', async () => {
        await open(new Uint8Array([1]), '../../a.png');
        assert.equal(path.dirname(path.dirname(opened[0])), root);
    });

    it('passes on why the system could not open it, and removes the copy', async () => {
        answer = 'No application is associated with this file';
        await assert.rejects(open(new Uint8Array([1]), 'a.png'), /No application/);
        assert.deepEqual(await readdir(root), []);
    });

    it('says how much of a link has been copied, by the page\'s own id for it', async () => {
        await open('https://bucket.example/a.pdf', 'a.pdf');
        assert.deepEqual(sent, [[Channels.DefaultAppProgress, 'copy-1', 'fetched'.length]]);
    });

    it('stops a cancelled copy, removes it and opens nothing', async () => {
        const started = Promise.withResolvers<void>();
        body = () => new ReadableStream({
            start(controller) { controller.enqueue(new Uint8Array([1])); },
            pull() { started.resolve(); return new Promise(() => undefined); },
        });
        const opening = open('https://bucket.example/a.pdf', 'a.pdf');
        await started.promise;
        cancel('another');
        cancel('copy-1');
        await assert.rejects(opening, /abort/i);
        assert.deepEqual(opened, []);
        assert.deepEqual(await readdir(root), []);
    });

    it('clears what an earlier run left, and minds nothing where there is nothing', async () => {
        await clearOpenedCopies(root);
        await mkdir(root);
        await writeFile(path.join(root, 'old.png'), 'x', { mode: 0o400 });
        await clearOpenedCopies(root);
        await assert.rejects(readdir(root), /ENOENT/);
    });

    it('allows what the page offers, and nothing the page does not', () => {
        for (const ext of DEFAULT_APP_EXTENSIONS) {
            assert.equal(defaultAppName(`a.${ext}`, undefined), `a.${ext}`);
        }
        for (const ext of ['csv', 'tsv', 'html', 'svg', 'exe', 'docx']) {
            assert.equal(DEFAULT_APP_EXTENSIONS.has(ext), false, ext);
            assert.equal(defaultAppName(`a.${ext}`, undefined), undefined, ext);
        }
    });
});
