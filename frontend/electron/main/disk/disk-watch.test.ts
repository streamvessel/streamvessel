import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Closable, FolderWatches, MAX_WATCHES_PER_PAGE, networkCheck, POLL_MS, pollingWatch, WATCH_QUIET_MS } from './disk-watch';

function harness(network = (_folder: string) => false) {
    const opened: { folder: string; changed: () => void; failed: () => void; closed: boolean }[] = [];
    const timers = new Map<number, { run: () => void; ms: number }>();
    let next = 0;
    const watches = new FolderWatches({
        watch: (folder, changed, failed): Closable => {
            const entry = { folder, changed, failed, closed: false };
            opened.push(entry);
            return { close: () => { entry.closed = true; } };
        },
        isNetwork: async folder => network(folder),
        setTimeout: (run, ms) => { timers.set(++next, { run, ms }); return next; },
        clearTimeout: handle => { timers.delete(handle as number); },
    });
    const flush = () => { const due = [...timers.values()]; timers.clear(); due.forEach(timer => timer.run()); };
    return { watches, opened, timers, flush };
}

describe('folder watches', () => {
    it('tells once, quiet for WATCH_QUIET_MS after the last change of a burst', async () => {
        const { watches, opened, timers, flush } = harness();
        const told: string[] = [];
        const id = await watches.start(1, '/home/u', changed => told.push(changed));
        opened[0].changed();
        opened[0].changed();
        opened[0].changed();
        assert.equal(timers.size, 1);
        assert.equal([...timers.values()][0].ms, WATCH_QUIET_MS);
        flush();
        assert.deepEqual(told, [id]);
    });

    it('watches no network folder', async () => {
        const { watches, opened } = harness(folder => folder.startsWith('\\\\'));
        assert.equal(await watches.start(1, '\\\\nas\\team', () => undefined), undefined);
        assert.equal(opened.length, 0);
    });

    it('stops a watch that fails, one stopped, and every watch of a page that goes; never another page\'s', async () => {
        const { watches, opened, flush } = harness();
        const told: string[] = [];
        const a = await watches.start(1, '/a', id => told.push(id));
        await watches.start(1, '/b', id => told.push(id));
        const c = await watches.start(2, '/c', id => told.push(id));
        watches.stop(2, a!);
        assert.equal(opened[0].closed, false);
        opened[0].changed();
        watches.stop(1, a!);
        flush();
        assert.deepEqual(told, [], 'a change pending when stopped is never told');
        opened[1].failed();
        assert.equal(opened[1].closed, true);
        watches.pageGone(2);
        assert.equal(opened[2].closed, true);
        assert.equal(watches.size, 0);
        assert.ok(c);
    });

    it('keeps at most MAX_WATCHES_PER_PAGE a page, stopping its oldest', async () => {
        const { watches, opened } = harness();
        for (let i = 0; i <= MAX_WATCHES_PER_PAGE; i++) await watches.start(1, `/f${i}`, () => undefined);
        assert.equal(opened[0].closed, true);
        assert.equal(watches.size, MAX_WATCHES_PER_PAGE);
    });

    it('calls a share or a remote drive letter a network folder on Windows, asking once per letter', async () => {
        const asked: string[] = [];
        const check = networkCheck('win32', async (_command, args) => {
            const letter = /'(.:)'/.exec(args[3])![1];
            asked.push(letter);
            return letter === 'Z:' ? 'Network\r\n' : 'Fixed\r\n';
        });
        assert.equal(await check('\\\\nas\\team'), true);
        assert.equal(await check('Z:\\work'), true);
        assert.equal(await check('C:\\Users'), false);
        assert.equal(await check('C:\\Users\\u'), false);
        assert.deepEqual(asked, ['Z:', 'C:']);
        assert.equal(await networkCheck('linux', async () => '')('/home/u'), false);
        const failing = networkCheck('win32', async () => { throw new Error('no PowerShell'); });
        assert.equal(await failing('D:\\'), true, 'a drive whose type cannot be read is left unwatched');
    });

    it('polls a folder on Windows: tells a change of its modified time, fails once it is gone', async () => {
        let mtime = 1;
        let tick: () => void = () => undefined;
        let cleared = false;
        let changes = 0;
        let failures = 0;
        const settle = () => new Promise(resolve => setImmediate(resolve));
        const watch = pollingWatch('C:\\work', () => changes++, () => failures++, 1, {
            mtime: async () => { if (mtime < 0) throw new Error('gone'); return mtime; },
            setInterval: (run, ms) => { assert.equal(ms, POLL_MS); tick = run; return 7; },
            clearInterval: handle => { cleared = handle === 7; },
        });
        await settle();
        tick(); await settle();
        assert.equal(changes, 0, 'the first look only reads the time, where nothing changed since the page asked');
        mtime = 2;
        tick(); await settle();
        assert.equal(changes, 1);
        mtime = -1;
        tick(); await settle();
        assert.equal(failures, 1);
        watch.close();
        assert.ok(cleared);
        mtime = 3;
        tick(); await settle();
        assert.equal(changes, 1, 'nothing is told once closed');

        let late = 0;
        pollingWatch('C:\\work', () => late++, () => undefined, 5, {
            mtime: async () => 6, setInterval: () => 0, clearInterval: () => undefined,
        });
        await settle();
        assert.equal(late, 1, 'a change made after the page asked, but before the first look, is told');
    });
});
