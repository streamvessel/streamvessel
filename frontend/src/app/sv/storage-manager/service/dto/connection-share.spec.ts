import { scopeKey, scopeKeyOf } from './connection-share';

describe('scopeKey', () => {

    it('treats the s3:// form and the bare form as one scope', () => {
        expect(scopeKey('s3://media/reports')).toBe(scopeKey('media/reports/'));
    });

    it('treats a bucket with and without a trailing slash as one scope', () => {
        expect(scopeKey('media')).toBe(scopeKey('media/'));
    });

    // The trap: `media/` parses to bucket `media` with an EMPTY prefix, which the server upserts
    // onto a whole-bucket grant. Appending a slash would make it 'media//' and miss the match.
    it('does not invent a prefix for a bucket-only path', () => {
        expect(scopeKey('media/')).toBe('media');
        expect(scopeKeyOf({ bucket: 'media', keyPrefix: '' })).toBe('media');
        expect(scopeKey('media/')).toBe(scopeKeyOf({ bucket: 'media', keyPrefix: '' }));
    });

    it('matches a stored grant against the same path typed by hand', () => {
        expect(scopeKeyOf({ bucket: 'media', keyPrefix: 'reports/' })).toBe(scopeKey('media/reports'));
    });

    // A `${undefined}` here keys the grant as 'media/undefined/', which matches nothing the owner
    // could type, so the upsert confirm never fires for it.
    it('reads a grant with no prefix as the whole bucket', () => {
        expect(scopeKeyOf({ bucket: 'media' })).toBe('media');
    });

    it('maps every spelling of the whole connection to one empty key', () => {
        expect(scopeKey('')).toBe('');
        expect(scopeKey('   ')).toBe('');
        expect(scopeKeyOf({ bucket: '', keyPrefix: '' })).toBe('');
    });
});
