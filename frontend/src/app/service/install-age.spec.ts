import { daysSinceInstall, secsSinceInstall } from './install-age';

describe('install age', () => {
    const INSTALL = Date.UTC(2026, 9, 1, 12);
    const DAY = 24 * 60 * 60 * 1000;

    it('buckets the days since install', () => {
        const cases: [
            number,
            string
        ][] = [
            [0, '0'], [DAY - 1, '0'],
            [DAY, '1'], [2 * DAY - 1, '1'],
            [2 * DAY, '2-7'], [8 * DAY - 1, '2-7'],
            [8 * DAY, '8-30'], [31 * DAY - 1, '8-30'],
            [31 * DAY, '31+'], [400 * DAY, '31+'],
        ];
        for (const [elapsed, bucket] of cases) {
            expect(daysSinceInstall(INSTALL, INSTALL + elapsed), `${elapsed} ms`).toBe(bucket);
        }
    });

    it('counts whole seconds', () => {
        expect(secsSinceInstall(INSTALL, INSTALL + 1999)).toBe(1);
    });

    it('reads a clock set back as no time at all', () => {
        expect(secsSinceInstall(INSTALL, INSTALL - 5000)).toBe(0);
        expect(daysSinceInstall(INSTALL, INSTALL - 3 * DAY)).toBe('0');
    });
});
