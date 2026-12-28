import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { DiskChild, DiskHost, DiskReply, DiskRequest, RESTARTED } from './disk-host';

class FakeChild extends EventEmitter implements DiskChild {
    readonly sent: DiskRequest[] = [];
    postMessage(message: DiskRequest): void { this.sent.push(message); }
    reply(message: DiskReply): void { this.emit('message', message); }
    exit(code = 1): void { this.emit('exit', code); }
}

function host() {
    const children: FakeChild[] = [];
    const disk = new DiskHost(() => {
        const child = new FakeChild();
        children.push(child);
        return child;
    });
    return { disk, children };
}

describe('the disk process host', () => {
    it('forks on the first call, not before, and forwards each call by id', async () => {
        const { disk, children } = host();
        assert.equal(children.length, 0);
        const a = disk.start('stat', { path: '/a' });
        const b = disk.start('roots', { places: [] });
        assert.equal(children.length, 1);
        assert.deepEqual(children[0].sent, [
            { id: a.id, op: 'stat', args: { path: '/a' } },
            { id: b.id, op: 'roots', args: { places: [] } },
        ]);
        children[0].reply({ id: b.id, value: ['home'] });
        children[0].reply({ id: a.id, error: { code: 'EACCES', message: 'denied' } });
        assert.deepEqual(await b.result, ['home']);
        await assert.rejects(a.result, (err: Error & { code: string }) => err.code === 'EACCES' && /\[EACCES\]/.test(err.message));
    });

    it('fails a cancelled call at once, tells the process, and drops its late answer', async () => {
        const { disk, children } = host();
        const call = disk.start('stat', { path: '/slow' });
        disk.cancel(call.id);
        await assert.rejects(call.result, /Cancelled/);
        assert.deepEqual(children[0].sent.at(-1), { cancel: call.id });
        children[0].reply({ id: call.id, value: null });
        assert.equal(disk.inFlight, 0);
        disk.cancel(call.id);
        assert.equal(children[0].sent.filter(m => 'cancel' in m).length, 1, 'a settled call is not cancelled again');
    });

    it('fails every call in flight when the process exits, and forks a new one for the next', async () => {
        const { disk, children } = host();
        const a = disk.start('stat', { path: '/a' });
        const b = disk.start('page.next', { cursor: 'c' });
        children[0].exit();
        await assert.rejects(a.result, new RegExp(RESTARTED.replace('.', '\\.')));
        await assert.rejects(b.result, /ERESTARTED/);
        const c = disk.start('stat', { path: '/c' });
        assert.equal(children.length, 2);
        children[1].reply({ id: c.id, value: null });
        assert.equal(await c.result, null);
        children[0].exit();
        assert.equal(disk.inFlight, 0, 'a late exit of the old process fails nothing of the new one\'s');
    });
});
