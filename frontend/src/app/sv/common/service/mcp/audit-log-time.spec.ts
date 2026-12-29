import { absoluteTime, dayHeading, dayKey, dayStarts, durationLabel, relativeTime, timeOfDay } from './audit-log-time';

const NOW = new Date('2026-12-15T12:00:00.000Z');

describe('audit log time', () => {

    it('says how long ago, coarsely', () => {
        expect(relativeTime('2026-12-15T11:59:30.000Z', NOW)).toBe('just now');
        expect(relativeTime('2026-12-15T11:55:00.000Z', NOW)).toBe('5 minutes ago');
        expect(relativeTime('2026-12-15T09:00:00.000Z', NOW)).toBe('3 hours ago');
        expect(relativeTime('2026-12-14T12:00:00.000Z', NOW)).toBe('yesterday');
        expect(relativeTime('2026-11-24T12:00:00.000Z', NOW)).toBe('3 weeks ago');
    });

    it('counts days as calendar days on the chosen clock, as the day headings do', () => {
        const lateNight = new Date('2026-12-15T01:00:00.000Z');
        // 28 hours back is two days back on the calendar: under "Sun, Dec 13", not "yesterday".
        expect(relativeTime('2026-12-13T21:00:00.000Z', lateNight, 'utc')).toBe('2 days ago');
        expect(dayHeading('2026-12-13T21:00:00.000Z', 'utc', lateNight)).not.toBe('Yesterday');
        expect(relativeTime('2026-12-14T00:00:00.000Z', lateNight, 'utc')).toBe('yesterday');
        // Two hours back, but before midnight: "yesterday", as its heading says.
        expect(relativeTime('2026-12-14T23:00:00.000Z', lateNight, 'utc')).toBe('yesterday');
        expect(relativeTime('2026-12-15T00:10:00.000Z', lateNight, 'utc')).toBe('50 minutes ago');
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

    it('heads the first row of each day only', () => {
        const rows = ['2026-12-15T11:00:00.000Z', '2026-12-15T08:00:00.000Z', '2026-12-14T20:00:00.000Z'];
        const starts = dayStarts(rows, row => row, 'utc', NOW);
        expect([...starts.entries()]).toEqual([[rows[0], 'Today'], [rows[2], 'Yesterday']]);
    });
});

// 01:23 on Mon Dec 28 in Los Angeles, 09:23 the same day in UTC.
const LOS_ANGELES = 'America/Los_Angeles';
const LOS_ANGELES_NOW = new Date('2026-12-28T09:23:00.000Z');

describe('audit log time on a clock west of UTC', () => {

    it('labels each row as its day heading does, counted from the same now', () => {
        const rows = [
            { at: '2026-12-28T09:22:40.000Z', clock: '01:22:40', label: 'just now', heading: 'Today' },
            { at: '2026-12-28T08:23:00.000Z', clock: '00:23:00', label: '1 hour ago', heading: 'Today' },
            // Three and nine hours back, but before midnight there.
            { at: '2026-12-28T06:13:00.000Z', clock: '22:13:00', label: 'yesterday', heading: 'Yesterday' },
            { at: '2026-12-27T08:03:09.000Z', clock: '00:03:09', label: 'yesterday', heading: 'Yesterday' },
            { at: '2026-12-25T14:23:00.000Z', clock: '06:23:00', label: '3 days ago', heading: 'Fri, Dec 25, 2026' },
        ];
        for (const row of rows) {
            expect(timeOfDay(row.at, LOS_ANGELES)).toBe(row.clock);
            expect(dayHeading(row.at, LOS_ANGELES, LOS_ANGELES_NOW)).toBe(row.heading);
            expect(relativeTime(row.at, LOS_ANGELES_NOW, LOS_ANGELES)).toBe(row.label);
        }
    });

    it('keeps hours on UTC, where the same row falls today', () => {
        expect(timeOfDay('2026-12-28T06:13:00.000Z', 'utc')).toBe('06:13:00');
        expect(relativeTime('2026-12-28T06:13:00.000Z', LOS_ANGELES_NOW, 'utc')).toBe('3 hours ago');
    });
});
