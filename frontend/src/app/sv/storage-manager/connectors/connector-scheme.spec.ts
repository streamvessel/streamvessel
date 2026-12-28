import { schemeFor } from './connector-scheme';

/**
 * The rule existed in three places before this file, in two different spellings:
 * bucket-selector's tooltip getter branched on the connector, its template hard-coded
 * 's3://', and the explorer breadcrumb hard-coded it too. The breadcrumb is the one
 * users read constantly, so a WebDAV folder announced itself as `s3:///photos/`.
 */
describe('schemeFor', () => {

    it('prefixes an S3 location, which is the spelling users already know', () => {
        expect(schemeFor('s3')).toBe('s3://');
    });

    // Undefined means s3 everywhere else in the scope contract, and a breadcrumb renders
    // before a connection's connector has been read back on at least one path.
    it('treats a missing connector as s3', () => {
        expect(schemeFor(undefined)).toBe('s3://');
    });

    /**
     * Not 'webdav://'. A WebDAV connection's address is an https URL, so a made-up scheme
     * would be actively wrong rather than merely decorative — and the connection's own
     * host is already the first breadcrumb segment. The same argument covers drive and
     * github, which have no URL scheme of their own either.
     */
    it('gives every other connector no scheme at all', () => {
        expect(schemeFor('webdav')).toBe('');
        expect(schemeFor('drive')).toBe('');
        expect(schemeFor('github')).toBe('');
    });
});
