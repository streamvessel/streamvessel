import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { DiskWrites, SaveFetch } from './disk-writes';
import { GONE, UNKNOWN_LIMIT_BYTES } from './recycle-bin';

const noPrograms = async (): Promise<string> => { throw new Error('no programs here'); };

/** A fetch that answers from a table, for saveUrl. */
function fetchFrom(table: Record<string, { status: number; body?: Uint8Array; failAfter?: number }>): SaveFetch {
    return async url => {
        const hit = table[url];
        if (!hit) throw new Error('unreachable');
        const body = hit.body === undefined ? null : new ReadableStream<Uint8Array>({
            start(controller) {
                if (hit.failAfter !== undefined) {
                    controller.enqueue(hit.body.slice(0, hit.failAfter));
                    controller.error(new Error('connection reset'));
                    return;
                }
                controller.enqueue(hit.body);
                controller.close();
            },
        });
        return { ok: hit.status < 300, status: hit.status, body };
    };
}

describe('DiskWrites', () => {
    let dir: string;
    let writes: DiskWrites;
    const at = (...parts: string[]) => path.join(dir, ...parts);
    const leftovers = async (folder = dir) => (await fs.readdir(folder)).filter(name => name.includes('.svpart-'));

    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sv-writes-'));
        writes = new DiskWrites('linux', noPrograms, fetchFrom({
            'https://bucket.example/a.bin': { status: 200, body: new Uint8Array([1, 2, 3, 4]) },
            'https://bucket.example/denied': { status: 403 },
            'https://bucket.example/reset': { status: 200, body: new Uint8Array(10), failAfter: 3 },
        }));
    });

    afterEach(async () => {
        await fs.rm(dir, { recursive: true, force: true });
    });

    it('saves a link, replacing what was there, with no temporary file left', async () => {
        await fs.writeFile(at('a.bin'), 'old');
        const progress: number[] = [];
        assert.deepEqual(await writes.saveUrl('https://bucket.example/a.bin', at('sub', 'a.bin'), n => progress.push(n)), { size: 4 });
        assert.deepEqual([...await fs.readFile(at('sub', 'a.bin'))], [1, 2, 3, 4]);
        assert.deepEqual(progress, [4]);
        await writes.saveUrl('https://bucket.example/a.bin', at('a.bin'));
        assert.deepEqual([...await fs.readFile(at('a.bin'))], [1, 2, 3, 4]);
        assert.deepEqual(await leftovers(), []);
    });

    it('refuses a link that is not http(s), and keeps the old file when a fetch fails', async () => {
        await assert.rejects(writes.saveUrl('file:///etc/passwd', at('x')), { code: 'EINVAL' });
        await assert.rejects(writes.saveUrl('svfile://r/abc', at('x')), { code: 'EINVAL' });
        await fs.writeFile(at('keep.bin'), 'old');
        await assert.rejects(writes.saveUrl('https://bucket.example/denied', at('keep.bin')), { code: 'EFETCH' });
        await assert.rejects(writes.saveUrl('https://bucket.example/reset', at('keep.bin')), /reset/);
        assert.equal(await fs.readFile(at('keep.bin'), 'utf8'), 'old');
        assert.deepEqual(await leftovers(), []);
    });

    it('stops a cancelled save and removes its temporary file', async () => {
        const stop = new AbortController();
        stop.abort();
        await assert.rejects(writes.saveUrl('https://bucket.example/a.bin', at('c.bin'), undefined, stop.signal));
        await assert.rejects(fs.stat(at('c.bin')));
        assert.deepEqual(await leftovers(), []);
    });

    it('writes a file chunk by chunk, each answered once on disk, and only then puts it in place', async () => {
        const text = (value: string) => new TextEncoder().encode(value);
        // A chunk may come before its stream has started: it waits for it.
        const first = writes.writeChunk(7, text('one '), false);
        const written = writes.writeStream(7, at('s.txt'), false);
        await first;
        await assert.rejects(fs.stat(at('s.txt')));
        await writes.writeChunk(7, text('two'), true);
        assert.deepEqual(await written, { size: 7 });
        assert.equal(await fs.readFile(at('s.txt'), 'utf8'), 'one two');
        assert.deepEqual((await fs.readdir(dir)).filter(name => name.includes('.svpart-')), []);
        // Over: a chunk after the end is refused.
        await assert.rejects(writes.writeChunk(7, text('late'), true), { code: 'ESTREAM' });
    });

    it('ends a streamed write cancelled before its first chunk is written, leaving nothing', async () => {
        const abort = new AbortController();
        const written = writes.writeStream(9, at('early.txt'), false, undefined, abort.signal);
        // Cancelled while the write still makes its folder and temporary file.
        abort.abort();
        await Promise.all([assert.rejects(written), assert.rejects(writes.writeChunk(9, new Uint8Array([1]), false))]);
        await assert.rejects(fs.stat(at('early.txt')));
        assert.deepEqual(await leftovers(), []);
    });

    it('leaves nothing where a streamed write is cancelled, and refuses its waiting chunk', async () => {
        const abort = new AbortController();
        const written = writes.writeStream(8, at('c.txt'), false, undefined, abort.signal);
        await writes.writeChunk(8, new Uint8Array([1, 2]), false);
        abort.abort();
        await assert.rejects(written);
        await assert.rejects(writes.writeChunk(8, new Uint8Array([3]), true));
        await assert.rejects(fs.stat(at('c.txt')));
        assert.deepEqual((await fs.readdir(dir)).filter(name => name.includes('.svpart-')), []);
    });

    it('writes bytes and copies a picked file', async () => {
        assert.deepEqual(await writes.writeBytes(at('w.txt'), new TextEncoder().encode('hi'), true), { size: 2 });
        assert.equal(await fs.readFile(at('w.txt'), 'utf8'), 'hi');
        assert.deepEqual(await writes.copyFromPath(at('w.txt'), at('deep', 'er', 'w2.txt')), { size: 2 });
        assert.equal(await fs.readFile(at('deep', 'er', 'w2.txt'), 'utf8'), 'hi');
        await assert.rejects(writes.copyFromPath(at('deep'), at('d2')), { code: 'EISDIR' });
    });

    it('copies and moves within the disk, a folder entry making the folder', async () => {
        await fs.mkdir(at('src', 'empty'), { recursive: true });
        await fs.writeFile(at('src', 'f.txt'), 'f');
        await writes.copy(at('src', 'empty'), at('dst', 'empty'), false);
        await writes.copy(at('src', 'f.txt'), at('dst', 'f.txt'), false);
        assert.ok((await fs.stat(at('dst', 'empty'))).isDirectory());
        assert.equal(await fs.readFile(at('src', 'f.txt'), 'utf8'), 'f');
        await writes.copy(at('src', 'f.txt'), at('moved', 'f.txt'), true);
        await assert.rejects(fs.stat(at('src', 'f.txt')));
        assert.equal(await fs.readFile(at('moved', 'f.txt'), 'utf8'), 'f');
        // The folder the move emptied is removed only when asked, and one still holding anything stays.
        await fs.writeFile(at('src', 'empty', 'late.txt'), 'x');
        assert.equal(await writes.removeEmptied([at('src'), at('src', 'empty')]), 0);
        await fs.rm(at('src', 'empty', 'late.txt'));
        assert.equal(await writes.removeEmptied([at('src'), at('src', 'empty')]), 2);
        await assert.rejects(fs.stat(at('src')));
    });

    it('moves a folder whole by one rename, its contents and all, making the folders above it', async () => {
        await fs.mkdir(at('photos', 'sub'), { recursive: true });
        await fs.writeFile(at('photos', 'sub', 'a.jpg'), 'a');
        const before = await fs.stat(at('photos', 'sub', 'a.jpg'));
        assert.deepEqual(await writes.moveFolder(at('photos'), at('archive', '2026', 'photos')), { moved: true });
        await assert.rejects(fs.stat(at('photos')));
        const after = await fs.stat(at('archive', '2026', 'photos', 'sub', 'a.jpg'));
        // Renamed, not copied: the same file.
        assert.equal(after.ino, before.ino);
    });

    it('leaves a folder already at the target to the walk, changing nothing', async () => {
        await fs.mkdir(at('photos'));
        await fs.writeFile(at('photos', 'a.jpg'), 'a');
        await fs.mkdir(at('archive', 'photos'), { recursive: true });
        await fs.writeFile(at('archive', 'photos', 'b.jpg'), 'b');
        assert.deepEqual(await writes.moveFolder(at('photos'), at('archive', 'photos')), { moved: false });
        assert.deepEqual(await fs.readdir(at('photos')), ['a.jpg']);
        assert.deepEqual(await fs.readdir(at('archive', 'photos')), ['b.jpg']);
    });

    it('leaves a link to a folder to the walk', async () => {
        await fs.mkdir(at('photos'));
        await fs.symlink(at('photos'), at('link'), 'junction');
        assert.deepEqual(await writes.moveFolder(at('link'), at('moved')), { moved: false });
        assert.deepEqual((await fs.readdir(dir)).sort(), ['link', 'photos']);
    });

    it('refuses to move a folder into itself, and a file as a folder', async () => {
        await fs.mkdir(at('photos'));
        await fs.writeFile(at('a.txt'), 'a');
        await assert.rejects(writes.moveFolder(at('photos'), at('photos', 'inner', 'photos')), { code: 'EINVAL' });
        await assert.rejects(writes.moveFolder(at('a.txt'), at('b')), { code: 'ENOTDIR' });
        assert.deepEqual((await fs.readdir(dir)).sort(), ['a.txt', 'photos']);
    });

    it('renames, refusing a taken name', async () => {
        await fs.writeFile(at('a.txt'), 'a');
        await fs.writeFile(at('b.txt'), 'b');
        await assert.rejects(writes.rename(at('a.txt'), at('b.txt')), { code: 'EEXIST' });
        await writes.rename(at('a.txt'), at('c.txt'));
        assert.equal(await fs.readFile(at('c.txt'), 'utf8'), 'a');
    });

    it('allows a change of case where names fold', async () => {
        const folding = new DiskWrites('win32', noPrograms, fetchFrom({}));
        await fs.writeFile(at('report.txt'), 'r');
        // On this Linux file system the two are different names, so only the check is exercised.
        await folding.rename(at('report.txt'), at('Report.txt'));
        assert.equal(await fs.readFile(at('Report.txt'), 'utf8'), 'r');
    });

    it('refuses a change of case onto another file, where a folder keeps case', async t => {
        const folding = new DiskWrites('win32', noPrograms, fetchFrom({}));
        await fs.writeFile(at('report.txt'), 'mine');
        await fs.writeFile(at('Report.txt'), 'theirs');
        // On NTFS (and default APFS) the second write found the first: there is one file, and
        // its change of case is the test above.
        if ((await fs.readdir(dir)).length !== 2) return t.skip('this folder folds case');
        await assert.rejects(folding.rename(at('report.txt'), at('Report.txt')), { code: 'EEXIST' });
        assert.equal(await fs.readFile(at('Report.txt'), 'utf8'), 'theirs');
    });

    it('writes a file whose name is near the longest the disk allows', async () => {
        const name = `${'n'.repeat(250)}.txt`;
        await writes.writeBytes(at(name), new Uint8Array([1]), false);
        assert.deepEqual(await fs.readdir(dir), [name]);
    });

    it('sweeps what the journal says a crashed write left, and never a file that only looks like one', async () => {
        const journal = at('journal');
        await fs.mkdir(path.join(dir, 'files'));
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        const file = (name: string) => path.join(dir, 'files', name); // the test's own fixed names
        await fs.mkdir(journal);
        await fs.writeFile(file('a.txt.svpart-0123abcd'), 'left by a crash');
        await fs.writeFile(path.join(journal, '0123abcd.txt'), file('a.txt.svpart-0123abcd'));
        await fs.writeFile(file('b.txt.svpart-89abcdef'), 'another instance still writing');
        await fs.writeFile(path.join(journal, '89abcdef.txt'), file('b.txt.svpart-89abcdef'));
        await fs.writeFile(file('c.txt.svpart-00000000'), 'the person\'s own, under our kind of name');
        // A note that names another file than its own tail is not followed.
        await fs.writeFile(path.join(journal, 'ffffffff.txt'), file('c.txt.svpart-00000000'));
        const hoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
        for (const name of ['a.txt.svpart-0123abcd', 'c.txt.svpart-00000000']) await fs.utimes(file(name), hoursAgo, hoursAgo);
        const journaled = new DiskWrites('linux', noPrograms, fetchFrom({}), journal);
        await journaled.writeBytes(file('d.txt'), new Uint8Array([1]), false);
        assert.deepEqual((await fs.readdir(path.join(dir, 'files'))).sort(),
            ['b.txt.svpart-89abcdef', 'c.txt.svpart-00000000', 'd.txt']);
        // Its own write's note went when the write ended; the live one's stays.
        assert.deepEqual(await fs.readdir(journal), ['89abcdef.txt']);
    });

    it('refuses a copy or move onto the very entry it comes from', async () => {
        await fs.writeFile(at('one.txt'), 'kept');
        await fs.symlink(dir, at('alias'));
        await assert.rejects(writes.copy(at('one.txt'), at('alias', 'one.txt'), true), (error: NodeJS.ErrnoException) => error.code === 'ESAME');
        await fs.mkdir(at('folder'));
        await assert.rejects(writes.copy(at('folder'), at('alias', 'folder'), true), (error: NodeJS.ErrnoException) => error.code === 'ESAME');
        assert.equal(await fs.readFile(at('one.txt'), 'utf8'), 'kept');
    });

    it('deletes for good each path on its own, and says why one stays', async () => {
        await fs.writeFile(at('a.txt'), 'a');
        await fs.mkdir(at('locked'));
        await fs.writeFile(at('locked', 'f'), 'f');
        await fs.chmod(at('locked'), 0o500);
        try {
            const answers = await writes.remove([at('locked', 'f'), at('a.txt')]);
            // The second path goes whatever befell the first.
            assert.equal(answers[1], undefined);
            // A folder's mode stops a delete only on POSIX, and not for root; Windows ignores it.
            const modeHolds = process.platform !== 'win32' && process.getuid?.() !== 0;
            if (modeHolds) {
                assert.equal(answers[0], 'It is in use, or you may not delete it.');
                await fs.stat(at('locked', 'f'));
            }
            await assert.rejects(fs.stat(at('a.txt')));
        } finally {
            await fs.chmod(at('locked'), 0o700);
        }
    });

    it('leaves the target as it was when a write is cancelled', async () => {
        await fs.writeFile(at('kept.txt'), 'old');
        const cancelled = new AbortController();
        cancelled.abort();
        await assert.rejects(writes.writeBytes(at('kept.txt'), new Uint8Array([1, 2]), true, cancelled.signal));
        await assert.rejects(writes.copy(at('kept.txt'), at('copy.txt'), false, cancelled.signal));
        await assert.rejects(writes.copy(at('kept.txt'), at('moved.txt'), true, cancelled.signal));
        assert.equal(await fs.readFile(at('kept.txt'), 'utf8'), 'old');
        assert.deepEqual((await fs.readdir(dir)).sort(), ['kept.txt']);
    });

    it('offers a link whose target is gone to the bin, rather than calling it gone', async () => {
        await fs.symlink(at('nowhere'), at('dangling'));
        assert.deepEqual(await writes.binCheck([at('dangling')]), [{ trash: true }]);
    });

    it('checks a batch against the bin, holding nothing back by size off Windows', async () => {
        await fs.writeFile(at('small'), new Uint8Array(10));
        await fs.writeFile(at('big'), new Uint8Array(UNKNOWN_LIMIT_BYTES));
        await fs.mkdir(at('folder'));
        await fs.symlink(at('folder'), at('link'));
        await fs.writeFile(at('folder', 'inside'), new Uint8Array(10));
        assert.deepEqual(await writes.binCheck([at('small'), at('big'), at('folder'), at('gone'), at('link', 'inside')]), [
            { trash: true },
            { trash: true },
            { trash: true },
            { trash: false, reason: GONE },
            { trash: true },
        ]);
    });
});
