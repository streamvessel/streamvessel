import { compactDate, fullDate, shortDateTime } from './compact-date';

// ICU puts a narrow no-break space before "PM"; the spec reads every space as one.
const plain = (text: string) => text.replace(/\s/g, ' ');

describe('compactDate()', () => {
    const now = new Date(2026, 9, 22, 12, 0);

    it('gives this year\'s date to the minute, with no year', () => {
        expect(compactDate(new Date(2026, 9, 20, 18, 9), now, 'en-GB')).toBe('20 Oct, 18:09');
        expect(plain(compactDate(new Date(2026, 9, 20, 18, 9), now, 'en-US'))).toBe('Oct 20, 6:09 PM');
    });

    it('gives an older date to the day, with its year', () => {
        expect(compactDate(new Date(2025, 9, 20, 18, 9), now, 'en-US')).toBe('Oct 20, 2025');
    });

    it('reads an ISO string as well as a Date', () => {
        const iso = new Date(2026, 0, 5, 7, 8).toISOString();
        expect(compactDate(iso, now, 'en-GB')).toBe('5 Jan, 7:08');
    });

    it('is short enough for the column in the locales it was measured in', () => {
        // Longest month, two-digit day, a 12-hour clock: the widest this year's form gets.
        ['en-US', 'en-GB', 'de-DE', 'fr-FR', 'ja-JP'].forEach(locale => expect(compactDate(new Date(2026, 8, 30, 23, 59), now, locale).length, locale).toBeLessThanOrEqual(16));
    });

    it('is empty for no date and for one that does not parse', () => {
        expect(compactDate(null, now)).toBe('');
        expect(compactDate(undefined, now)).toBe('');
        expect(compactDate('', now)).toBe('');
        expect(compactDate('n/a', now)).toBe('');
    });
});

describe('fullDate()', () => {
    it('carries the year and the seconds', () => {
        const text = fullDate(new Date(2026, 9, 20, 18, 9, 7), 'en-GB');
        expect(text).toContain('2026');
        expect(text).toContain('18:09:07');
    });

    it('is empty for no date', () => {
        expect(fullDate(undefined)).toBe('');
    });
});

describe('shortDateTime()', () => {
    it('gives the year and the minute, but not the seconds', () => {
        expect(shortDateTime(new Date(2026, 9, 20, 18, 9, 7), 'en-GB')).toBe('20 Oct 2026, 18:09');
    });

    it('is empty for a value that does not parse', () => {
        expect(shortDateTime('n/a')).toBe('');
    });
});
