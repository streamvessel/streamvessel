import { compareKeys, lastKey } from './key-order';

describe('key order', () => {
    it('orders keys by their UTF-8 bytes, as S3 lists them', () => {
        // U+FF5E sorts above U+1F600 in UTF-16 code units, and below it in UTF-8 bytes.
        expect(compareKeys('\uff5e', '\u{1f600}')).toBeLessThan(0);
        expect('\uff5e' < '\u{1f600}').toBe(false);
        expect(compareKeys('a', 'a/')).toBeLessThan(0);
        expect(compareKeys('b', 'b')).toBe(0);
    });

    it('finds the key listed last', () => {
        expect(lastKey(['b', '\u{1f600}', '\uff5e', 'a'])).toBe('\u{1f600}');
        expect(lastKey([])).toBeUndefined();
    });
});
