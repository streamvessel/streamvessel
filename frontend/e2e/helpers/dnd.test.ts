import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dragRowToRow } from './dnd';

type FakeHandle = { disposed: number };

function handle(): any {
    const h: FakeHandle = { disposed: 0 };
    return Object.assign(h, { dispose: async () => { h.disposed++; } });
}

function locator(resolve: () => any): any {
    return { waitFor: async () => {}, elementHandle: async () => resolve() };
}

function pageWith(evaluated: any[]): any {
    return { evaluate: async (_fn: unknown, args: unknown) => { evaluated.push(args); } };
}

describe('dragRowToRow handle lifetime', () => {
    it('disposes both handles after the drag', async () => {
        const src = handle();
        const dest = handle();
        const evaluated: any[] = [];

        await dragRowToRow(pageWith(evaluated), locator(() => src), locator(() => dest));

        assert.equal(evaluated.length, 1);
        assert.equal(src.disposed, 1);
        assert.equal(dest.disposed, 1);
    });

    // elementHandle() throws a TimeoutError rather than resolving null, so resolving
    // the source outside the try would leak it whenever the destination fails.
    it('disposes the source when the destination cannot be resolved', async () => {
        const src = handle();
        const boom = new Error('locator.elementHandle: Timeout 30000ms exceeded');
        const evaluated: any[] = [];

        await assert.rejects(
            dragRowToRow(pageWith(evaluated), locator(() => src), locator(() => { throw boom; })),
            /Timeout 30000ms exceeded/);

        assert.equal(evaluated.length, 0);
        assert.equal(src.disposed, 1);
    });
});
