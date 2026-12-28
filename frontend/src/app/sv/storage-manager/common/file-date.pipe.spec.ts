import { compactDate, fullDate } from './compact-date';
import { FileDatePipe } from './file-date.pipe';

describe('FileDatePipe', () => {
    const pipe = new FileDatePipe();
    // No trailing Z: parsed as local time, so the expectations hold in any zone.
    const value = '2024-03-05T07:08:09';

    it('gives the compact column text by default', () => {
        expect(pipe.transform(value)).toBe(compactDate(value));
        expect(pipe.transform(value)).not.toBe('');
    });

    it('gives the full timestamp for a tooltip', () => {
        expect(pipe.transform(value, 'full')).toBe(fullDate(value));
        expect(pipe.transform(value, 'full')).toContain('7:08:09');
    });

    it('is blank for nothing and for text that does not parse', () => {
        expect(pipe.transform(null)).toBe('');
        expect(pipe.transform(undefined, 'full')).toBe('');
        expect(pipe.transform('n/a')).toBe('');
    });
});
