import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Channels } from '../../shared/ipc-channels';
import { DiskChild, DiskHost, DiskReply, DiskRequest } from '../disk/disk-host';
import { ReadTokens } from '../disk/read-tokens';
import { DiskCaller, registerDiskHandlers } from './disk';
import { DiskPins, PinsFiles } from '../disk/disk-pins';
import { Closable, FolderWatches } from '../disk/disk-watch';

class FakeChild extends EventEmitter implements DiskChild {
    readonly sent: DiskRequest[] = [];
    answer: (request: Extract<DiskRequest, { op: string }>) => unknown = () => null;
    postMessage(message: DiskRequest): void {
        this.sent.push(message);
        if ('op' in message) {
            const value = this.answer(message);
            if (value !== undefined) queueMicrotask(() => this.emit('message', { id: message.id, value } as DiskReply));
        }
    }
}

/** No pins and no watches, for the specs about other channels. */
function noPins() {
    return {
        pins: new DiskPins('/data/disk-pins.json', 'linux', { read: () => undefined, write: () => undefined }),
        pickFolder: async () => undefined,
        dragOut: () => undefined,
        watches: new FolderWatches({
            watch: () => ({ close: () => undefined }), isNetwork: async () => false,
            setTimeout: () => undefined, clearTimeout: () => undefined,
        }),
    };
}

class FakePage extends EventEmitter implements DiskCaller {
    readonly sent: unknown[][] = [];
    constructor(readonly id: number) { super(); }
    send(...args: unknown[]): void { this.sent.push(args); }
    isDestroyed(): boolean { return false; }
}

describe('disk channels', () => {
    let child: FakeChild;
    let tokens: ReadTokens;
    let handlers: Record<string, (event: unknown, ...args: unknown[]) => unknown>;
    let page: FakePage;
    let shellCalls: string[];
    let answerDialog: number;
    let pins: DiskPins;
    let picked: string | undefined;
    let dragged: { sender: number; files: string[] }[];
    let watched: { folder: string; changed: () => void; closed: boolean }[];
    let timers: (() => void)[];
    const call = (...args: unknown[]) => handlers[Channels.DiskCall]({ sender: page }, ...args) as Promise<unknown>;
    const token = (...args: unknown[]) => handlers[Channels.DiskToken]({ sender: page }, ...args) as Promise<string>;

    beforeEach(() => {
        child = new FakeChild();
        tokens = new ReadTokens();
        handlers = {};
        page = new FakePage(7);
        shellCalls = [];
        answerDialog = 1;
        const stored = new Map<string, string>();
        const files: PinsFiles = { read: file => stored.get(file), write: (file, text) => { stored.set(file, text); } };
        pins = new DiskPins('/data/disk-pins.json', 'linux', files);
        picked = undefined;
        dragged = [];
        watched = [];
        timers = [];
        const watches = new FolderWatches({
            watch: (folder, changed): Closable => {
                const entry = { folder, changed, closed: false };
                watched.push(entry);
                return { close: () => { entry.closed = true; } };
            },
            isNetwork: async folder => folder.startsWith('/net/'),
            setTimeout: run => { timers.push(run); return timers.length; },
            clearTimeout: handle => { timers[(handle as number) - 1] = () => undefined; },
        });
        registerDiskHandlers({
            handle: (channel, fn) => { handlers[channel] = fn; },
            on: (channel, fn) => { handlers[channel] = fn; },
        }, {
            host: new DiskHost(() => child),
            tokens,
            places: () => [{ id: 'home', path: '/home/u' }],
            pins,
            pickFolder: async () => picked,
            watches,
            dragOut: (sender, files) => { dragged.push({ sender: sender.id, files }); },
            platform: 'linux',
            shell: {
                trashItem: async file => { shellCalls.push(`trash ${file}`); },
                showItemInFolder: file => { shellCalls.push(`show ${file}`); },
                openPath: async file => { shellCalls.push(`open ${file}`); return ''; },
            },
            ask: async options => { shellCalls.push(`ask ${options.title}`); return { response: answerDialog }; },
        });
    });

    it('forwards a listing on the absolute path the id names', async () => {
        child.answer = () => ({ entries: [{ name: 'a.txt', kind: 'file', size: 1 }] });
        const page1 = await call('c1', 'page.open', { rootId: 'home', path: 'Docs/', foldersOnly: true });
        assert.deepEqual(page1, { entries: [{ name: 'a.txt', kind: 'file', size: 1 }] });
        assert.deepEqual((child.sent[0] as { args: unknown }).args, { folder: '/home/u/Docs', foldersOnly: true });
    });

    it('hands roots the places main knows of', async () => {
        child.answer = () => ['home'];
        assert.deepEqual(await call('c1', 'roots', {}), ['home']);
        assert.deepEqual((child.sent[0] as { args: unknown }).args, { places: [{ id: 'home', path: '/home/u' }] });
    });

    describe('pins', () => {
        const pinCall = () => handlers[Channels.DiskPin]({ sender: page }) as Promise<{ id: string; name: string } | undefined>;

        it('pins only a folder picked in main\'s own dialog, and names it to the page by id and name alone', async () => {
            assert.equal(await pinCall(), undefined, 'cancelled: nothing pinned');
            picked = '/mnt/projects/site';
            const pin = await pinCall();
            assert.match(pin!.id, /^pin-[a-z0-9]{10}$/);
            assert.equal(pin!.name, 'site');
            assert.deepEqual(await handlers[Channels.DiskPins]({ sender: page }), [pin]);
            // The pin is a root after the drives, listed without asking the disk process about it.
            child.answer = () => ['home'];
            assert.deepEqual(await call('c1', 'roots', {}), ['home', pin!.id]);
            assert.deepEqual((child.sent[0] as { args: unknown }).args, { places: [{ id: 'home', path: '/home/u' }] });
            // And a root every call resolves.
            child.answer = () => null;
            await call('c2', 'stat', { rootId: pin!.id, path: 'a.txt' });
            assert.deepEqual((child.sent.at(-1) as { args: unknown }).args, { path: '/mnt/projects/site/a.txt' });
        });

        it('unpins only a pin, and refuses one there is none of', async () => {
            picked = '/mnt/projects/site';
            const pin = await pinCall();
            await assert.rejects(handlers[Channels.DiskUnpin]({ sender: page }, 'home') as Promise<void>, /not pinned/);
            await assert.rejects(handlers[Channels.DiskUnpin]({ sender: page }, '/mnt/projects/site') as Promise<void>, /not pinned/);
            await handlers[Channels.DiskUnpin]({ sender: page }, pin!.id);
            assert.deepEqual(await handlers[Channels.DiskPins]({ sender: page }), []);
            await assert.rejects(call('c1', 'stat', { rootId: pin!.id, path: 'a.txt' }), /no such place/);
        });
    });

    describe('dragging out', () => {
        const dragOut = (items: unknown, sender: DiskCaller = page) => handlers[Channels.DiskDragOut]({ sender }, items);

        it('starts the OS drag from the page that asked, on the paths main finds for its ids', () => {
            dragOut([{ rootId: 'home', path: 'Docs/' }, { rootId: 'home', path: 'Docs/a.txt' }]);
            assert.deepEqual(dragged, [{ sender: 7, files: ['/home/u/Docs', '/home/u/Docs/a.txt'] }]);
        });

        it('starts nothing for a path, a place itself, a root there is none of, or nothing named', () => {
            dragOut([{ rootId: 'home', path: '../etc/passwd' }]);
            dragOut([{ rootId: 'home', path: '/etc/passwd' }]);
            dragOut([{ rootId: 'home', path: '' }]);
            dragOut([{ rootId: 'drive-z', path: 'a.txt' }]);
            dragOut([]);
            dragOut('/home/u/a.txt');
            // One bad item stops the whole drag: the page dragged them as one.
            dragOut([{ rootId: 'home', path: 'a.txt' }, { rootId: 'home', path: '../b.txt' }]);
            assert.deepEqual(dragged, []);
        });
    });

    describe('watches', () => {
        const watchCall = (rootId: unknown, relPath: unknown) =>
            handlers[Channels.DiskWatch]({ sender: page }, rootId, relPath) as Promise<string | undefined>;

        it('watches a folder the page names by id, and tells the page once a burst of changes is over', async () => {
            const id = await watchCall('home', 'Docs/');
            assert.equal(watched[0].folder, '/home/u/Docs');
            watched[0].changed();
            watched[0].changed();
            assert.equal(page.sent.length, 0);
            timers.forEach(run => run());
            assert.deepEqual(page.sent, [[Channels.DiskChanged, id]]);
        });

        it('refuses a file, a path that is not an id and a root there is none of; a network folder is not watched', async () => {
            await assert.rejects(watchCall('home', 'a.txt'), /not a folder/);
            await assert.rejects(watchCall('home', '../'), /not a path/);
            await assert.rejects(watchCall('drive-z', ''), /no such place/);
            picked = '/net/share/team';
            const pin = await (handlers[Channels.DiskPin]({ sender: page }) as Promise<{ id: string }>);
            assert.equal(await watchCall(pin.id, ''), undefined);
            assert.equal(watched.length, 0);
        });

        it('stops a watch on unwatch from its own page alone, and every watch of a page that goes', async () => {
            const first = await watchCall('home', 'Docs/');
            await watchCall('home', '');
            handlers[Channels.DiskUnwatch]({ sender: new FakePage(8) }, first);
            assert.equal(watched[0].closed, false);
            handlers[Channels.DiskUnwatch]({ sender: page }, first);
            assert.equal(watched[0].closed, true);
            page.emit('did-navigate');
            assert.equal(watched[1].closed, true);
        });
    });

    it('refuses an unknown operation, a root there is none of, and a path that is not an id, without asking the disk', async () => {
        await assert.rejects(call('c1', 'remove', { rootId: 'home', path: 'a' }), /Unknown disk operation/);
        await assert.rejects(call('c1', 'stat', { rootId: 'drive-c', path: 'a' }), /no such place/);
        await assert.rejects(call('c1', 'stat', { rootId: 'home', path: '../etc/passwd' }), /not a path/);
        await assert.rejects(call('c1', 'stat', { rootId: 'home', path: '/etc/passwd' }), /not a path/);
        await assert.rejects(call('c1', 'page.next', {}), /not open/);
        assert.equal(child.sent.length, 0);
    });

    it('cancels the call the page names, and only that page\'s', async () => {
        child.answer = () => undefined;
        const pending = call('slow', 'stat', { rootId: 'home', path: 'a' });
        handlers[Channels.DiskCancel]({ sender: new FakePage(8) }, 'slow');
        assert.equal(child.sent.filter(m => 'cancel' in m).length, 0);
        handlers[Channels.DiskCancel]({ sender: page }, 'slow');
        await assert.rejects(pending, /Cancelled/);
        assert.equal(child.sent.filter(m => 'cancel' in m).length, 1);
    });

    it('cancels a page\'s calls in flight when it reloads or closes, and no other page\'s', async () => {
        child.answer = () => undefined;
        const other = new FakePage(8);
        const mine = call('slow', 'stat', { rootId: 'home', path: 'a' });
        const theirs = handlers[Channels.DiskCall]({ sender: other }, 'slow', 'stat', { rootId: 'home', path: 'b' }) as Promise<unknown>;
        page.emit('did-navigate');
        await assert.rejects(mine, /Cancelled/);
        assert.equal(child.sent.filter(m => 'cancel' in m).length, 1);
        const next = call('again', 'stat', { rootId: 'home', path: 'a' });
        page.emit('destroyed');
        await assert.rejects(next, /Cancelled/);
        other.emit('destroyed');
        await assert.rejects(theirs, /Cancelled/);
    });

    it('mints a token for a file the disk saw, never for a folder or nothing', async () => {
        child.answer = request => 'op' in request && request.op === 'stat' && (request.args as { path: string }).path === '/home/u/a.txt'
            ? { name: 'a.txt', kind: 'file', size: 3 }
            : 'op' in request && (request.args as { path: string }).path === '/home/u/Docs' ? { name: 'Docs', kind: 'folder' } : null;
        const url = await token('home', 'a.txt', 'fetch');
        assert.deepEqual(tokens.use(url)?.file, { rootId: 'home', relPath: 'a.txt' });
        await assert.rejects(token('home', 'Docs', 'viewer'), /no longer there/);
        await assert.rejects(token('home', 'gone.txt', 'viewer'), /no longer there/);
        await assert.rejects(token('home', 'a.txt', 'forever'), /lifetime/);
        await assert.rejects(token('home', '../a.txt', 'viewer'), /not a path/);
        // One file, one id: with its slash `a.txt/` names a folder, and '' the root.
        await assert.rejects(token('home', 'a.txt/', 'viewer'), /not a file/);
        await assert.rejects(token('home', '', 'fetch'), /not a file/);
    });

    it('drops a page\'s tokens when it reloads or closes', async () => {
        child.answer = () => ({ name: 'a.txt', kind: 'file', size: 3 });
        await token('home', 'a.txt', 'viewer');
        await token('home', 'a.txt', 'viewer');
        assert.equal(tokens.count(7), 2);
        page.emit('did-navigate');
        assert.equal(tokens.count(7), 0);
        await token('home', 'a.txt', 'viewer');
        page.emit('destroyed');
        assert.equal(tokens.count(7), 0);
    });

    it('refuses a write to a name Windows cannot keep, on every platform, before the disk process', async () => {
        for (const bad of ['CON', 'nul.txt', 'COM1', 'a.', 'b ', 'x?y', 'Docs/LPT9/a.txt', 'tab\there']) {
            await assert.rejects(call('w', 'mkdir', { rootId: 'home', path: `${bad}/` }), /EBADNAME/, bad);
            await assert.rejects(call('w', 'writeBytes', { rootId: 'home', path: bad, bytes: new Uint8Array(1), mark: true }), /EBADNAME/, bad);
        }
        await assert.rejects(call('w', 'rename', { rootId: 'home', path: 'a.txt', newName: 'aux' }), /EBADNAME/);
        await assert.rejects(call('w', 'rename', { rootId: 'home', path: 'a.txt', newName: 'x/y' }), /EBADNAME/);
        await assert.rejects(call('w', 'copy', { rootId: 'home', path: 'a.txt', toRootId: 'home', toPath: 'prn', move: false }), /EBADNAME/);
        assert.equal(child.sent.length, 0);
    });

    it('renames within the folder, a folder keeping its slash', async () => {
        child.answer = () => null;
        await call('r', 'rename', { rootId: 'home', path: 'Docs/Old/', newName: 'New' });
        assert.deepEqual((child.sent[0] as { args: unknown }).args, { from: '/home/u/Docs/Old', to: '/home/u/Docs/New' });
        await assert.rejects(call('r', 'rename', { rootId: 'home', path: '', newName: 'x' }), /cannot be renamed/);
    });

    it('moves a folder whole only from a folder to a folder, never a place itself, held to Windows\' names', async () => {
        child.answer = () => ({ moved: true });
        assert.deepEqual(await call('m', 'moveFolder', { rootId: 'home', path: 'Docs/Old/', toRootId: 'home', toPath: 'Archive/Old/' }), { moved: true });
        assert.deepEqual((child.sent[0] as { op: string; args: unknown }), {
            id: (child.sent[0] as { id: number }).id, op: 'moveFolder',
            args: { from: '/home/u/Docs/Old', to: '/home/u/Archive/Old' },
        });
        await assert.rejects(call('m', 'moveFolder', { rootId: 'home', path: '', toRootId: 'home', toPath: 'x/' }), /not a folder/);
        await assert.rejects(call('m', 'moveFolder', { rootId: 'home', path: 'a.txt', toRootId: 'home', toPath: 'b/' }), /not a folder/);
        await assert.rejects(call('m', 'moveFolder', { rootId: 'home', path: 'a/', toRootId: 'home', toPath: 'b' }), /not a folder/);
        await assert.rejects(call('m', 'moveFolder', { rootId: 'home', path: 'a/', toRootId: 'home', toPath: 'con/' }), /EBADNAME/);
        await assert.rejects(call('m', 'moveFolder', { rootId: 'home', path: 'a/', toRootId: 'home', toPath: '../b/' }), /not a path/);
        assert.equal(child.sent.length, 1);
    });

    it('copies a picked file only from an absolute path, and sends its progress to the page', async () => {
        await assert.rejects(call('u', 'copyFromPath', { from: 'relative.txt', rootId: 'home', path: 'a.txt' }), /not a file/);
        await assert.rejects(call('u', 'copyFromPath', { from: '/x\0y', rootId: 'home', path: 'a.txt' }), /not a file/);
        child.answer = request => {
            queueMicrotask(() => child.emit('message', { id: request.id, progress: 5 } as DiskReply));
            return undefined;
        };
        const pending = call('u', 'copyFromPath', { from: '/tmp/pick.bin', rootId: 'home', path: 'a.bin' });
        await new Promise(resolve => setTimeout(resolve, 5));
        child.emit('message', { id: (child.sent[0] as { id: number }).id, value: { size: 9 } } as DiskReply);
        assert.deepEqual(await pending, { size: 9 });
        assert.deepEqual(page.sent, [[Channels.DiskProgress, 'u', 5]]);
    });

    it('removes only folders a move emptied', async () => {
        await assert.rejects(call('m', 'removeEmptied', { rootId: 'home', paths: ['a.txt'] }), /not a folder/);
        child.answer = () => 1;
        assert.equal(await call('m', 'removeEmptied', { rootId: 'home', paths: ['Docs/A/'] }), 1);
    });

    it('skips the bin for Delete permanently, behind the same dialog, and only for a plain true', async () => {
        const trash = (forGood: unknown) =>
            handlers[Channels.DiskTrash]({ sender: page }, [{ rootId: 'home', path: 'a.txt' }], forGood) as Promise<unknown>;
        child.answer = request => request.op === 'binCheck' ? [{ trash: true }] : request.op === 'remove' ? [undefined] : null;
        assert.deepEqual(await trash(true), [{ outcome: 'kept', reason: 'Nothing was deleted.', declined: true }]);
        assert.deepEqual(shellCalls, ['ask Delete permanently?']);
        assert.equal(child.sent.filter(m => 'op' in m && m.op === 'remove').length, 0);

        answerDialog = 0;
        assert.deepEqual(await trash(true), [{ outcome: 'deleted' }]);

        shellCalls = [];
        assert.deepEqual(await trash('yes'), [{ outcome: 'trashed' }]);
        assert.deepEqual(shellCalls, ['trash /home/u/a.txt']);
    });

    it('trashes what the bin takes and deletes the rest only on the dialog\'s yes', async () => {
        const trash = (items: unknown) => handlers[Channels.DiskTrash]({ sender: page }, items) as Promise<unknown>;
        child.answer = request => request.op === 'binCheck'
            ? [{ trash: true }, { trash: false, reason: 'Too big for the Recycle Bin, or this drive has none.' }]
            : request.op === 'remove' ? [undefined] : null;
        const items = [{ rootId: 'home', path: 'small.txt' }, { rootId: 'home', path: 'big.iso' }];
        assert.deepEqual(await trash(items), [{ outcome: 'trashed' }, { outcome: 'kept', reason: 'Too big for the Recycle Bin, or this drive has none.', declined: true }]);
        assert.deepEqual(shellCalls, ['trash /home/u/small.txt', 'ask Delete permanently?']);
        assert.equal(child.sent.filter(m => 'op' in m && m.op === 'remove').length, 0);

        answerDialog = 0;
        shellCalls = [];
        assert.deepEqual(await trash(items), [{ outcome: 'trashed' }, { outcome: 'deleted' }]);
        const removes = child.sent.filter(m => 'op' in m && m.op === 'remove') as { args: unknown }[];
        assert.deepEqual(removes.map(m => m.args), [{ paths: ['/home/u/big.iso'] }]);

        await assert.rejects(trash([{ rootId: 'home', path: '' }]), /cannot be deleted/);
        await assert.rejects(trash([]), /Name what/);
    });

    it('says whether the bin would take each item, deleting nothing', async () => {
        child.answer = request => request.op === 'binCheck' ? [{ trash: true }, { trash: false, reason: 'no' }] : null;
        assert.deepEqual(await call('t', 'trashable', { items: [{ rootId: 'home', path: 'a' }, { rootId: 'home', path: 'b' }] }), [true, false]);
        const checked = child.sent.filter(m => 'op' in m && m.op === 'binCheck') as { args: unknown }[];
        assert.deepEqual(checked.map(m => m.args), [{ paths: ['/home/u/a', '/home/u/b'] }]);
        await assert.rejects(call('t', 'trashable', { items: [{ rootId: 'home', path: '../x' }] }), /not a path/);
        await assert.rejects(call('t', 'trashable', { items: [] }), /Name what/);
    });

    it('reads the space of drives alone, named by id, and none off Windows', async () => {
        child.answer = request => request.op === 'space' ? (request.args as { paths: string[] }).paths.map(() => ({ free: 1, total: 2 })) : null;
        // Linux has no drive letters: nothing is asked of the disk process.
        assert.deepEqual(await call('s', 'space', { rootIds: ['drive-c', 'home'] }), [null, null]);
        assert.equal(child.sent.filter(m => 'op' in m && m.op === 'space').length, 0);
        await assert.rejects(call('s', 'space', { rootIds: 'drive-c' }), /Name the drives/);
        await assert.rejects(call('s', 'space', { rootIds: Array.from({ length: 27 }, () => 'drive-c') }), /Name the drives/);

        handlers = {};
        registerDiskHandlers({
            handle: (channel, fn) => { handlers[channel] = fn; },
            on: (channel, fn) => { handlers[channel] = fn; },
        }, {
            host: new DiskHost(() => child), tokens, places: () => [{ id: 'home', path: 'C:\\Users\\u' }], platform: 'win32', ...noPins(),
            shell: { trashItem: async () => undefined, showItemInFolder: () => undefined, openPath: async () => '' },
            ask: async () => ({ response: 1 }),
        });
        assert.deepEqual(await call('s', 'space', { rootIds: ['home', 'drive-c', 'C:\\', 'drive-d', 7] }),
            [null, { free: 1, total: 2 }, null, { free: 1, total: 2 }, null]);
        const asked = child.sent.filter(m => 'op' in m && m.op === 'space') as { args: unknown }[];
        assert.deepEqual(asked.map(m => m.args), [{ paths: ['C:\\', 'D:\\'] }]);
    });

    it('on Windows, gives the shell no name it would read as another, and takes a picked file from a drive only', async () => {
        handlers = {};
        registerDiskHandlers({
            handle: (channel, fn) => { handlers[channel] = fn; },
            on: (channel, fn) => { handlers[channel] = fn; },
        }, {
            host: new DiskHost(() => child), tokens, places: () => [{ id: 'home', path: 'C:\\Users\\u' }], platform: 'win32', ...noPins(),
            shell: {
                trashItem: async file => { shellCalls.push(`trash ${file}`); },
                showItemInFolder: file => { shellCalls.push(`show ${file}`); },
                openPath: async file => { shellCalls.push(`open ${file}`); return ''; },
            },
            ask: async () => ({ response: 1 }),
        });
        child.answer = request => request.op === 'stat' ? { name: 'x', kind: 'folder' }
            : request.op === 'binCheck' ? [{ trash: true }] : null;
        await assert.rejects(handlers[Channels.DiskOpenWithDefault]({ sender: page }, 'home', 'evil.exe.') as Promise<unknown>, /Rename it first/);
        await assert.rejects(handlers[Channels.DiskShowInFolder]({ sender: page }, 'home', 'a ') as Promise<unknown>, /Rename it first/);
        assert.deepEqual(await handlers[Channels.DiskTrash]({ sender: page }, [{ rootId: 'home', path: 'big.iso.' }, { rootId: 'home', path: 'ok.txt' }]),
            [{ outcome: 'kept', reason: 'Windows cannot open this name. Rename it first.' }, { outcome: 'trashed' }]);
        assert.deepEqual(shellCalls, ['trash C:\\Users\\u\\ok.txt']);
        // Asked ahead, the same name is not taken: the page shows nothing as moved that will not be.
        assert.deepEqual(await handlers[Channels.DiskCall]({ sender: page }, 't', 'trashable',
            { items: [{ rootId: 'home', path: 'big.iso.' }, { rootId: 'home', path: 'ok.txt' }] }), [false, true]);
        const copy = (from: string) => handlers[Channels.DiskCall]({ sender: page }, 'c', 'copyFromPath', { from, rootId: 'home', path: 'a.bin' }) as Promise<unknown>;
        for (const from of ['\\\\host\\share\\x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', 'C:\\Users\\..\\x']) {
            await assert.rejects(copy(from), /not a file/, from);
        }
    });

    it('answers one delete at a time, so two native dialogs never show at once', async () => {
        child.answer = request => request.op === 'binCheck'
            ? (request.args as { paths: string[] }).paths.map(() => ({ trash: false, reason: 'Too big for the Recycle Bin, or this drive has none.' }))
            : null;
        let open = 0;
        let most = 0;
        let release: () => void;
        const held = new Promise<void>(resolve => release = resolve);
        handlers = {};
        registerDiskHandlers({
            handle: (channel, fn) => { handlers[channel] = fn; },
            on: (channel, fn) => { handlers[channel] = fn; },
        }, {
            host: new DiskHost(() => child), tokens, places: () => [{ id: 'home', path: '/home/u' }], platform: 'linux', ...noPins(),
            shell: { trashItem: async () => undefined, showItemInFolder: () => undefined, openPath: async () => '' },
            ask: async () => {
                most = Math.max(most, ++open);
                await held;
                open--;
                return { response: 1 };
            },
        });
        const trash = (path: string) => handlers[Channels.DiskTrash]({ sender: page }, [{ rootId: 'home', path }]) as Promise<unknown>;
        const both = Promise.all([trash('a.iso'), trash('b.iso')]);
        await new Promise(resolve => setTimeout(resolve, 20));
        release!();
        await both;
        assert.equal(most, 1);
    });

    it('opens a document at once, and asks before opening a program', async () => {
        const open = (relPath: string) => handlers[Channels.DiskOpenWithDefault]({ sender: page }, 'home', relPath) as Promise<boolean>;
        child.answer = () => ({ name: 'x', kind: 'file', size: 1 });
        assert.equal(await open('report.pdf'), true);
        assert.deepEqual(shellCalls, ['open /home/u/report.pdf']);
        shellCalls = [];
        assert.equal(await open('setup.exe'), false);
        assert.deepEqual(shellCalls, ['ask Open this file?']);
        answerDialog = 0;
        shellCalls = [];
        assert.equal(await open('run.ps1'), true);
        assert.deepEqual(shellCalls, ['ask Open this file?', 'open /home/u/run.ps1']);
        // A browser runs an SVG's script, and Office a legacy document's macros.
        for (const kind of ['picture.svg', 'old.doc', 'feed.xml']) {
            answerDialog = 1;
            shellCalls = [];
            assert.equal(await open(kind), false);
            assert.deepEqual(shellCalls, ['ask Open this file?']);
        }
    });

    it('says whether one root holds a place under another, reading no disk', async () => {
        const holds = (args: unknown) => handlers[Channels.DiskCall]({ sender: page }, 'h1', 'holds', args) as Promise<boolean>;
        assert.equal(await holds({ rootId: 'home', path: '', innerRootId: 'home', innerPath: 'a/b/' }), true);
        assert.equal(await holds({ rootId: 'home', path: 'a/', innerRootId: 'home', innerPath: 'ab/' }), false);
        assert.equal(child.sent.length, 0);
        await assert.rejects(holds({ rootId: 'home', path: '../', innerRootId: 'home', innerPath: '' }), /not a path/);
    });
});
