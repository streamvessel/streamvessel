import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rendererRecovery, RecoveryDeps } from './renderer-recovery';

describe('rendererRecovery', () => {
    let clock: number;
    let reloads: number;
    let quits: number;
    let offers: string[];
    let answer: boolean;
    let logged: string[];
    let deps: RecoveryDeps;

    const crash = { reason: 'oom', exitCode: -1 };

    beforeEach(() => {
        clock = 0;
        reloads = 0;
        quits = 0;
        offers = [];
        answer = true;
        logged = [];
        deps = {
            reload: () => { reloads++; },
            offerReload: async (reason) => { offers.push(reason); return answer; },
            quit: () => { quits++; },
            log: (m) => { logged.push(m); },
            now: () => clock,
        };
    });

    it('logs every exit and leaves a clean one alone', () => {
        rendererRecovery(deps)({ reason: 'clean-exit', exitCode: 0 });
        assert.equal(reloads, 0);
        assert.match(logged[0], /clean-exit/);
    });

    it('reloads a crashed renderer up to the limit without asking', () => {
        const onGone = rendererRecovery(deps, 3, 60_000);
        for (let i = 0; i < 3; i++) onGone(crash);
        assert.equal(reloads, 3);
        assert.deepEqual(offers, []);
        assert.equal(logged.length, 3);
    });

    it('asks once past the limit, and reloads again when told to', async () => {
        const onGone = rendererRecovery(deps, 3, 60_000);
        for (let i = 0; i < 4; i++) onGone(crash);
        onGone(crash); // a crash while the question is open asks nothing more
        await Promise.resolve();
        assert.deepEqual(offers, ['oom']);
        assert.equal(reloads, 4);
        assert.equal(quits, 0);
    });

    it('quits when the user declines', async () => {
        answer = false;
        const onGone = rendererRecovery(deps, 1, 60_000);
        onGone(crash);
        onGone(crash);
        await Promise.resolve();
        assert.equal(reloads, 1);
        assert.equal(quits, 1);
    });

    it('asks again after a question that could not be asked', async () => {
        deps.offerReload = (reason) => { offers.push(reason); return Promise.reject(new Error('window destroyed')); };
        const onGone = rendererRecovery(deps, 1, 60_000);
        onGone(crash);
        onGone(crash);
        await new Promise(resolve => setImmediate(resolve));
        onGone(crash);
        assert.deepEqual(offers, ['oom', 'oom']);
        assert.match(logged.at(-2), /could not ask/);
    });

    it('forgets crashes older than the window', () => {
        const onGone = rendererRecovery(deps, 2, 60_000);
        onGone(crash);
        onGone(crash);
        clock = 60_000;
        onGone(crash);
        assert.equal(reloads, 3);
        assert.deepEqual(offers, []);
    });
});
