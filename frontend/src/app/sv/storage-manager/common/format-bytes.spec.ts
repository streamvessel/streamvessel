import { compactBytes, compactBytesOf, exactBytes, formatBytes, sizeAndDate, sizeLabel } from './format-bytes';

// The same package, defaults and units as the `filesize` pipe the table and tiles use:
// decimal (kB, MB, GB), so the confirm text and a row never disagree about one upload.
describe('formatBytes', () => {
    it('formats bytes with no unit division', () => {
        expect(formatBytes(0)).toBe('0 B');
    });

    it('formats kilobytes the way the pipe does', () => {
        expect(formatBytes(4096)).toBe('4.1 kB');
    });

    it('formats megabytes the way the pipe does', () => {
        expect(formatBytes(1_048_576)).toBe('1.05 MB');
    });

    it('formats gigabytes the way the pipe does', () => {
        expect(formatBytes(1_342_177_280)).toBe('1.34 GB');
    });
});

// A size column and its tooltip: blank where there is no size, never a filesize throw.
describe('sizeLabel / exactBytes', () => {
    it('formats a size, and leaves a missing one blank', () => {
        expect(sizeLabel(328_745)).toBe('328.75 kB');
        expect(sizeLabel(0)).toBe('0 B');
        expect(sizeLabel(undefined)).toBe('');
        expect(sizeLabel(null)).toBe('');
    });

    it('gives the exact bytes, and nothing for a missing size', () => {
        expect(exactBytes(328_745)).toBe(`${(328_745).toLocaleString()} bytes`);
        expect(exactBytes(undefined)).toBeNull();
    });
});

describe('sizeAndDate', () => {
    it('joins the two halves, and keeps either alone', () => {
        expect(sizeAndDate(328_745, 'Oct 20, 18:09')).toBe('328.75 kB · Oct 20, 18:09');
        expect(sizeAndDate(undefined, 'Oct 20, 18:09')).toBe('Oct 20, 18:09');
        expect(sizeAndDate(1, '')).toBe('1 B');
    });
});

describe('compactBytes', () => {
    it('keeps three significant digits and no padding zeros', () => {
        expect(compactBytes(209_720_000)).toBe('210 MB');
        expect(compactBytes(12_580_000)).toBe('12.6 MB');
        expect(compactBytes(2_000_000)).toBe('2 MB');
        expect(compactBytes(786_430)).toBe('786 kB');
        // Rounds up into the next unit rather than reading "1000 kB".
        expect(compactBytes(999_600)).toBe('1 MB');
    });
});

describe('compactBytesOf', () => {
    it('says a shared unit once', () => {
        expect(compactBytesOf(4_190_000, 9_440_000)).toBe('4.19 of 9.44 MB');
        expect(compactBytesOf(786_000, 9_440_000)).toBe('786 kB of 9.44 MB');
    });
});
