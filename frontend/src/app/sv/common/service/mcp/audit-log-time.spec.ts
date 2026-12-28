import { absoluteTime, dayHeading, dayKey, durationLabel, relativeTime, timeOfDay } from './audit-log-time';

const NOW = new Date('2026-12-15T12:00:00.000Z');

describe('audit log time', () => {

    it('says how long ago, coarsely', () => {
        expect(relativeTime('2026-12-15T11:59:30.000Z', NOW)).toBe('just now');
        expect(relativeTime('2026-12-15T11:55:00.000Z', NOW)).toBe('5 minutes ago');
        expect(relativeTime('2026-12-15T09:00:00.000Z', NOW)).toBe('3 hours ago');
        expect(relativeTime('2026-12-14T12:00:00.000Z', NOW)).toBe('yesterday');
        expect(relativeTime('2026-11-24T12:00:00.000Z', NOW)).toBe('3 weeks ago');
    });

    it('writes UTC times as UTC and says so', () => {
        expect(absoluteTime('2026-12-15T09:05:07.000Z', 'utc')).toBe('Dec 15, 2026, 09:05:07 UTC');
        expect(timeOfDay('2026-12-15T09:05:07.000Z', 'utc')).toBe('09:05:07');
        expect(absoluteTime('2026-12-15T09:05:07.000Z', 'local')).not.toContain('UTC');
    });

    it('groups by day on the chosen clock', () => {
        expect(dayKey('2026-12-14T23:30:00.000Z', 'utc')).toBe('2026-12-14');
        expect(dayHeading('2026-12-15T01:00:00.000Z', 'utc', NOW)).toBe('Today');
        expect(dayHeading('2026-12-14T01:00:00.000Z', 'utc', NOW)).toBe('Yesterday');
        expect(dayHeading('2026-12-10T01:00:00.000Z', 'utc', NOW)).toBe('Thu, Dec 10, 2026');
    });

    it('writes durations in the unit that reads best', () => {
        expect(durationLabel(120)).toBe('120 ms');
        expect(durationLabel(1440)).toBe('1.4 s');
        expect(durationLabel(12_400)).toBe('12 s');
        expect(durationLabel(125_000)).toBe('2 min 5 s');
        expect(durationLabel(120_000)).toBe('2 min');
    });
});
