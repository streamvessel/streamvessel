import { encodePathSegments } from './encode-path-segments';

describe('encodePathSegments', () => {
    it('encodes a # so it cannot truncate the URL', () => {
        expect(encodePathSegments('notes#1.txt')).toBe('notes%231.txt');
    });

    it('encodes a ? so it cannot truncate the URL', () => {
        expect(encodePathSegments('what?.txt')).toBe('what%3F.txt');
    });

    it('keeps the separators between segments and encodes each segment on its own', () => {
        expect(encodePathSegments('team a/sub#dir/what?.txt')).toBe('team%20a/sub%23dir/what%3F.txt');
    });

    it('escapes a literal % rather than treating the name as already encoded', () => {
        expect(encodePathSegments('a%2Fb')).toBe('a%252Fb');
    });
});
