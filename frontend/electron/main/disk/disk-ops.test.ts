import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, opendir, rm, symlink, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { DISK_PAGE_SIZE } from '../../shared/disk';
import { DiskOps, failureOf } from './disk-ops';

const none = async (): Promise<string> => { throw new Error('not run'); };

describe('disk operations', () => {
    let dir: string;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), 'sv-disk-ops-'));
        await mkdir(path.join(dir, 'big'));
        await Promise.all(Array.from({ length: DISK_PAGE_SIZE + 5 }, (_, i) =>
            // Security: the test's own fixture names under its temporary folder.
            // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
            writeFile(path.join(dir, 'big', `f${i}.txt`), 'x'.repeat(i % 7))));
        await mkdir(path.join(dir, 'mixed', 'sub'), { recursive: true });
        await writeFile(path.join(dir, 'mixed', 'a.txt'), 'hello');
        await symlink(path.join(dir, 'mixed', 'sub'), path.join(dir, 'mixed', 'loop'));
        await symlink(path.join(dir, 'nowhere'), path.join(dir, 'mixed', 'broken'));
    });
    after(() => rm(dir, { recursive: true, force: true }));

    it('marks a dot-name hidden, and what the folder\'s attribute read names', async () => {
        const folder = await mkdtemp(path.join(os.tmpdir(), 'sv-disk-hidden-'));
        try {
            await mkdir(path.join(folder, '.cache'));
            await mkdir(path.join(folder, 'AppData'));
            await writeFile(path.join(folder, 'notes.txt'), 'x');
            const asked: string[] = [];
            const ops = new DiskOps('win32', none, undefined, async at => {
                asked.push(at);
                return new Set(['appdata']);
            });
            const page = await ops.open(folder);
            const hidden = Object.fromEntries(page.entries.map(e => [e.name, !!e.hidden]));
            assert.deepEqual(hidden, { '.cache': true, AppData: true, 'notes.txt': false });
            assert.deepEqual(asked, [folder], 'asked once, for the folder listed');
            assert.equal((await ops.stat(path.join(folder, '.cache')))?.hidden, true);
            assert.equal((await ops.stat(path.join(folder, 'notes.txt')))?.hidden, undefined);
        } finally {
            await rm(folder, { recursive: true, force: true });
        }
    });

    it('lists the folder in full where the attribute read fails', async () => {
        const ops = new DiskOps('win32', none, undefined, async () => { throw new Error('no cmd'); });
        const page = await ops.open(path.join(dir, 'mixed'));
        assert.ok(page.entries.length > 0);
        assert.ok(page.entries.every(e => !e.hidden));
    });

    it('pages a folder at most a page at a time, and closes its cursor on the last page', async () => {
        const ops = new DiskOps('linux', none);
        const first = await ops.open(path.join(dir, 'big'));
        assert.equal(first.entries.length, DISK_PAGE_SIZE);
        assert.ok(first.cursor);
        assert.equal(ops.openCursors, 1);
        const second = await ops.next(first.cursor);
        assert.equal(second.entries.length, 5);
        assert.equal(second.cursor, undefined);
        assert.equal(ops.openCursors, 0);
        const names = new Set([...first.entries, ...second.entries].map(e => e.name));
        assert.equal(names.size, DISK_PAGE_SIZE + 5);
        await assert.rejects(ops.next(first.cursor), /closed/);
    });

    it('describes each entry, marks a link, and leaves out one that points nowhere', async () => {
        const ops = new DiskOps('linux', none);
        const page = await ops.open(path.join(dir, 'mixed'));
        const byName = Object.fromEntries(page.entries.map(e => [e.name, e]));
        assert.deepEqual(Object.keys(byName).sort(), ['a.txt', 'loop', 'sub']);
        assert.equal(byName['a.txt'].kind, 'file');
        assert.equal(byName['a.txt'].size, 5);
        assert.ok(byName['a.txt'].modified > 0);
        assert.equal(byName.sub.kind, 'folder');
        assert.equal(byName.sub.link, undefined);
        assert.deepEqual([byName.loop.kind, byName.loop.link], ['folder', true]);
    });

    // The walk descends no folder marked a link, so one pointing back at the root cannot loop. On
    // Windows a junction (and a mount point) is the same reparse point Node reports as a link.
    it('marks a link back to the root a link, whatever it points at, never a plain folder', async () => {
        const root = await mkdtemp(path.join(os.tmpdir(), 'sv-disk-root-'));
        try {
            await symlink(root, path.join(root, 'up'), process.platform === 'win32' ? 'junction' : 'dir');
            for (const foldersOnly of [false, true]) {
                const page = await new DiskOps(process.platform, none).open(root, foldersOnly);
                assert.deepEqual(page.entries, [{ ...page.entries[0], name: 'up', kind: 'folder', link: true }]);
            }
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('answers folders alone when asked', async () => {
        const ops = new DiskOps('linux', none);
        const page = await ops.open(path.join(dir, 'mixed'), true);
        assert.deepEqual(page.entries.map(e => e.name).sort(), ['loop', 'sub']);
    });

    it('closes a cursor nobody asked for in a while', async () => {
        const ops = new DiskOps('linux', none, 20);
        const first = await ops.open(path.join(dir, 'big'));
        assert.equal(ops.openCursors, 1);
        await new Promise(resolve => setTimeout(resolve, 60));
        assert.equal(ops.openCursors, 0);
        await assert.rejects(ops.next(first.cursor));
    });

    it('answers a failure by its code, never with Node\'s message and its absolute path', async () => {
        const error = await opendir(path.join(dir, 'missing')).catch((e: unknown) => e);
        const failure = failureOf(error);
        assert.equal(failure.code, 'ENOENT');
        assert.ok(!failure.message.includes(dir), failure.message);
        assert.equal(failureOf(Object.assign(new Error('This listing was closed.'), { code: 'ECURSOR' })).message,
            'This listing was closed.');
    });

    it('stats one entry, and answers null where nothing is', async () => {
        const ops = new DiskOps('linux', none);
        assert.equal((await ops.stat(path.join(dir, 'mixed', 'a.txt')))?.size, 5);
        assert.equal((await ops.stat(path.join(dir, 'mixed', 'loop')))?.link, true);
        assert.equal(await ops.stat(path.join(dir, 'mixed', 'gone.txt')), null);
        assert.equal(await ops.stat(path.join(dir, 'mixed', 'a.txt', 'below')), null);
    });

    it('lists the places that are folders, once each, then the drives fsutil names', async () => {
        const asked: string[][] = [];
        const ops = new DiskOps('win32', async (file, args) => {
            asked.push([file, ...args]);
            return 'Drives: C:\\ D:\\ \r\n';
        });
        const roots = await ops.roots([
            { id: 'home', path: dir },
            { id: 'documents', path: path.join(dir, 'missing') },
            { id: 'desktop', path: dir },
            { id: 'pictures', path: path.join(dir, 'mixed') },
        ]);
        assert.deepEqual(roots, ['home', 'pictures', 'drive-c', 'drive-d']);
        assert.deepEqual(asked, [['fsutil', 'fsinfo', 'drives']]);
        assert.deepEqual(await new DiskOps('win32', none).drives(), [], 'none where fsutil fails');
        assert.deepEqual(await new DiskOps('linux', none).roots([{ id: 'home', path: dir }]), ['home']);
    });
});
