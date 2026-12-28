import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_SIZE, portsOf, resolveAll } from './env';

const MAIN_CHECKOUT = '/home/dev/streamvessel';
const WORKTREE_CHECKOUT = '/home/dev/streamvessel/.worktrees/feature-x';

describe('resolveAll', () => {
    it('derives a base inside the reserved band, aligned to the block size', () => {
        for (const checkout of [MAIN_CHECKOUT, WORKTREE_CHECKOUT]) {
            const base = resolveAll(checkout, {}).ministackPort;
            assert.ok(base >= 20000 && base <= 29996, `base ${base} outside the band for ${checkout}`);
            assert.equal(base % 4, 0, `base ${base} is not block-aligned`);
        }
    });

    // A derivation that ignored its argument would pass every other test here.
    it('gives two checkouts a different project name and a different base', () => {
        const main = resolveAll(MAIN_CHECKOUT, {});
        const worktree = resolveAll(WORKTREE_CHECKOUT, {});
        assert.notEqual(main.project, worktree.project);
        assert.notEqual(main.ministackPort, worktree.ministackPort);
    });

    // Two HEX characters instead of two BYTES yields 0-255, collapsing the band to 20000-21020.
    it('spreads across the full 2500-block band, not the low 256 blocks', () => {
        const bases = Array.from({ length: 20 }, (_, i) => resolveAll(`/tmp/checkout-${i}`, {}).ministackPort);
        assert.ok(
            Math.max(...bases) > 21020,
            `every base fell in the low 256 blocks — check readUInt16BE: ${bases.sort((a, b) => a - b).join()}`,
        );
    });

    it('names a valid Compose project', () => {
        assert.match(resolveAll(MAIN_CHECKOUT, {}).project, /^sv-e2e-[0-9a-f]{8}$/);
    });

    it('wires the four ports off one base', () => {
        const result = resolveAll(MAIN_CHECKOUT, {});
        assert.equal(result.vhostStubPort, result.ministackPort + 1);
        assert.equal(result.webServerPort, result.ministackPort + 2);
        assert.equal(result.webdavPort, result.ministackPort + 3);
    });

    /**
     * The block is BLOCK_SIZE wide and now full, so a fifth service added without widening
     * it lands in the NEXT checkout's block — on another worktree's MiniStack.
     *
     * Counted against BLOCK_SIZE and over portsOf(), not against a literal 4 and the one
     * port already asserted to be `base + 3`. The earlier version of this did the latter
     * and could not fail: it re-read a number the test above had just pinned, and a fifth
     * port added beside it would not have been looked at.
     */
    it('keeps every derived port inside the block', () => {
        for (const checkout of [MAIN_CHECKOUT, WORKTREE_CHECKOUT]) {
            const all = resolveAll(checkout, {});
            for (const port of portsOf(all)) {
                assert.ok(port >= all.ministackPort && port < all.ministackPort + BLOCK_SIZE,
                    `port ${port} is outside the block at ${all.ministackPort}`);
            }
            assert.equal(new Set(portsOf(all)).size, portsOf(all).length, 'ports must differ');
        }
    });

    // 65532 + 3 is 65535, the last legal port, so the top of the range is exactly full.
    it('reaches the top of the range without running past it', () => {
        const all = resolveAll(MAIN_CHECKOUT, { E2E_PORT_BASE: '65532' });

        assert.equal(Math.max(...portsOf(all)), 65535);
    });
});

describe('E2E_PORT_BASE', () => {
    it('moves the whole block, not just the base', () => {
        const result = resolveAll(MAIN_CHECKOUT, { E2E_PORT_BASE: '31000' });
        assert.deepEqual(
            [result.ministackPort, result.vhostStubPort, result.webServerPort, result.webdavPort],
            [31000, 31001, 31002, 31003],
        );
    });

    it('leaves the derived base alone when empty', () => {
        assert.deepEqual(resolveAll(MAIN_CHECKOUT, { E2E_PORT_BASE: '' }), resolveAll(MAIN_CHECKOUT, {}));
    });

    it('accepts the top of the range, 65532', () => {
        assert.equal(resolveAll(MAIN_CHECKOUT, { E2E_PORT_BASE: '65532' }).ministackPort, 65532);
    });

    // A base that is not a multiple of 4 can overlap a neighbouring checkout's block.
    it('rejects a misaligned, out-of-range or non-numeric value', () => {
        for (const bad of ['31001', '80', '65534', 'nope', '1e4', '0x2710', '31000.0']) {
            assert.throws(
                () => resolveAll(MAIN_CHECKOUT, { E2E_PORT_BASE: bad }),
                /E2E_PORT_BASE/,
                `expected "${bad}" to be rejected`,
            );
        }
    });
});

describe('E2E_WEB_PORT', () => {
    it('overrides only the dev server port', () => {
        const result = resolveAll(MAIN_CHECKOUT, { E2E_WEB_PORT: '4200' });
        const derived = resolveAll(MAIN_CHECKOUT, {});
        assert.equal(result.webServerPort, 4200);
        assert.equal(result.ministackPort, derived.ministackPort);
        assert.equal(result.vhostStubPort, derived.vhostStubPort);
    });

    it('rejects an out-of-range value', () => {
        assert.throws(() => resolveAll(MAIN_CHECKOUT, { E2E_WEB_PORT: '80' }), /E2E_WEB_PORT/);
    });
});
