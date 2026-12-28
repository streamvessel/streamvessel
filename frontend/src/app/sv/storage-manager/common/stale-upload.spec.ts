import { ageDays, ageHours, isRecent, isStale, RECENT_UPLOAD_HOURS, STALE_UPLOAD_DAYS } from './stale-upload';

describe('stale-upload', () => {
    const NOW = Date.parse('2026-09-20T12:00:00Z');
    const daysAgo = (days: number) => new Date(NOW - days * 24 * 3600 * 1000).toISOString();
    const hoursAgo = (hours: number) => new Date(NOW - hours * 3600 * 1000).toISOString();

    it('pins the two thresholds the UI quotes', () => {
        expect(STALE_UPLOAD_DAYS).toBe(7);
        expect(RECENT_UPLOAD_HOURS).toBe(24);
    });

    it('counts whole days and whole hours', () => {
        expect(ageDays(daysAgo(6.9), NOW)).toBe(6);
        expect(ageDays(daysAgo(7), NOW)).toBe(7);
        expect(ageHours(hoursAgo(23.5), NOW)).toBe(23);
    });

    it('is stale at exactly seven days and not a minute before', () => {
        expect(isStale(daysAgo(7), NOW)).toBe(true);
        expect(isStale(new Date(NOW - 7 * 24 * 3600 * 1000 + 60_000).toISOString(), NOW)).toBe(false);
    });

    it('is recent under 24 hours and not at 24', () => {
        expect(isRecent(hoursAgo(23), NOW)).toBe(true);
        expect(isRecent(hoursAgo(24), NOW)).toBe(false);
    });

    // A device clock behind S3 makes "started" land in the future.
    it('clamps a future start to zero', () => {
        expect(ageDays(daysAgo(-2), NOW)).toBe(0);
        expect(ageHours(hoursAgo(-2), NOW)).toBe(0);
    });

    it('treats an unparsable date as age zero', () => {
        expect(ageDays('not a date', NOW)).toBe(0);
        expect(isRecent('not a date', NOW)).toBe(true);
    });
});
