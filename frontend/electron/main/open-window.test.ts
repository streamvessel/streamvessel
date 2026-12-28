import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Channels } from '../shared/ipc-channels';
import { openWindowBeforeStore } from './open-window';

/** A store whose reads answer only once `release` is called, as on a stalled disk. */
class StalledKv extends EventEmitter {
    release!: () => void;
    private readonly released = new Promise<void>(resolve => { this.release = resolve; });
    constructor(readonly store: Map<string, unknown>) { super(); }
    async get(key: string) { await this.released; return this.store.get(key); }
    async set(key: string, value: unknown) { this.store.set(key, value); }
    async remove(key: string) { this.store.delete(key); }
}

describe('openWindowBeforeStore', () => {
    it('opens the window while the store stalls, and its first read sees the corrected flags', async () => {
        const kv = new StalledKv(new Map<string, unknown>([
            ['extensionUpdate', { available: true, version: '0.2.0' }],
            ['reopenAfterUpdate', { requestedAt: Date.now() }],
        ]));
        const handlers = new Map<string, (...args: any[]) => any>();
        const reads: Promise<unknown>[] = [];
        const answers: unknown[] = [];

        const reconciled = openWindowBeforeStore({
            kv: kv as any,
            version: '0.2.0',
            ipc: { handle: (channel, fn) => { handlers.set(channel, fn); }, on: () => undefined },
            BrowserWindow: { getAllWindows: () => [] },
            // The page reads as soon as it loads, so the handler has to be there already.
            openWindow: () => {
                for (const key of ['extensionUpdate', 'updateAppliedToast']) {
                    reads.push(handlers.get(Channels.StorageGet)!({}, key).then((value: unknown) => answers.push(value)));
                }
            },
        });
        assert.equal(reads.length, 2, 'the window opened before the store answered');
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(answers, [], 'its reads wait for the store');

        kv.release();
        await reconciled;
        await Promise.all(reads);
        assert.equal(answers[0], undefined, 'no banner for the version already running');
        assert.equal((answers[1] as { version: string }).version, '0.2.0', 'the "updated to" toast');
    });
});
