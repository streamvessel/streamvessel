import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel } from 'worker_threads';
import { chunkPortOf, ChunkSource, pumpTo, streamFromPort } from './read-stream';
import { electronLike } from './node-ports.test';

function pair() {
    const { port1, port2 } = new MessageChannel();
    return { main: chunkPortOf(electronLike(port1)), disk: chunkPortOf(electronLike(port2)) };
}

/** A source of `count` chunks that records how far it was read and whether it was let go of. */
function counted(count: number) {
    const state = { read: 0, destroyed: false };
    const source: ChunkSource = {
        async *[Symbol.asyncIterator]() {
            for (let i = 0; i < count && !state.destroyed; i++) {
                state.read++;
                yield new Uint8Array([i]);
            }
        },
        destroy: () => { state.destroyed = true; },
    };
    return { source, state };
}

describe('a body across the port', () => {
    it('carries every chunk in order, then ends once', async () => {
        const { main, disk } = pair();
        const { source, state } = counted(10);
        let ended = 0;
        const body = streamFromPort(main, () => ended++);
        const pumped = pumpTo(disk, source);
        const bytes = new Uint8Array(await new Response(body).arrayBuffer());
        await pumped;
        assert.deepEqual([...bytes], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        assert.equal(ended, 1);
        assert.equal(state.destroyed, true, 'the file is closed');
    });

    it('reads no further ahead than main has room for', async () => {
        const { main, disk } = pair();
        const { source, state } = counted(1000);
        const body = streamFromPort(main);
        const pumped = pumpTo(disk, source);
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.ok(state.read <= 6, `read ${state.read} chunks with nobody reading`);
        await body.cancel();
        await pumped;
    });

    it('closes the file when the page cancels the body midway', async () => {
        const { main, disk } = pair();
        const { source, state } = counted(1000);
        let ended = 0;
        const body = streamFromPort(main, () => ended++);
        const pumped = pumpTo(disk, source);
        const reader = body.getReader();
        await reader.read();
        await reader.cancel();
        await pumped;
        assert.equal(state.destroyed, true);
        assert.equal(ended, 1);
    });

    // A response nobody reads and nobody cancels must not hold the file until the app quits.
    it('lets go of a body main stops asking for', async () => {
        const { main, disk } = pair();
        const { source, state } = counted(1000);
        let ended = 0;
        const body = streamFromPort(main, () => ended++);
        const pumped = pumpTo(disk, source, 50);
        await pumped;
        assert.equal(state.destroyed, true);
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(ended, 1, 'main hears the port close');
        await assert.rejects(new Response(body).arrayBuffer());
    });

    it('fails the body, rather than hanging, when the disk process goes away', async () => {
        const { main, disk } = pair();
        const body = streamFromPort(main);
        disk.close();
        await assert.rejects(new Response(body).arrayBuffer(), /disk service stopped/);
    });
});
