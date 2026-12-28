import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startupSteps } from './startup-log';

describe('startupSteps', () => {
    it('logs each step with its own time, the processor time it took, and the time since the start', () => {
        const lines: string[] = [];
        let clock = 1_000;
        let cpu = 200;
        const step = startupSteps(line => lines.push(line), () => clock, () => cpu);

        clock = 1_040;
        cpu = 230;
        step('ready');
        clock = 24_040;
        cpu = 235;
        step('store reconciled');

        assert.deepEqual(lines, [
            '[startup] ready: 40 ms (30 ms of processor time), 40 ms in all',
            '[startup] store reconciled: 23000 ms (5 ms of processor time), 23040 ms in all',
        ]);
    });
});
