import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Channels } from '../../shared/ipc-channels';
import { DiskChild, DiskHost, DiskReply, DiskRequest } from '../disk/disk-host';
import { ReadTokens } from '../disk/read-tokens';
import { DiskCaller, registerDiskHandlers } from './disk';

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
    const call = (...args: unknown[]) => handlers[Channels.DiskCall]({ sender: page }, ...args) as Promise<unknown>;
    const token = (...args: unknown[]) => handlers[Channels.DiskToken]({ sender: page }, ...args) as Promise<string>;

    beforeEach(() => {
        child = new FakeChild();
        tokens = new ReadTokens();
        handlers = {};
        page = new FakePage(7);
        registerDiskHandlers({
            handle: (channel, fn) => { handlers[channel] = fn; },
            on: (channel, fn) => { handlers[channel] = fn; },
        }, {
            host: new DiskHost(() => child),
            tokens,
            places: () => [{ id: 'home', path: '/home/u' }],
            platform: 'linux',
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
});
