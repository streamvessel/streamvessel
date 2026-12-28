import { draftError, duplicateIndexes, normalizeKeyPrefix, sharedFloor, tokenScopeLabel, toTokenScope } from './mcp-token-scope';
import { SharedScope } from '../../../storage-manager/service/dto/connection-share';

describe('mcp-token-scope', () => {

    describe('normalizeKeyPrefix', () => {
        it('adds the trailing slash the server stores', () => {
            expect(normalizeKeyPrefix('reports')).toBe('reports/');
        });

        it('keeps an existing trailing slash', () => {
            expect(normalizeKeyPrefix('reports/2026/')).toBe('reports/2026/');
        });

        // A leading slash would match no key and leave the token silently inert.
        it('strips leading slashes', () => {
            expect(normalizeKeyPrefix('//reports')).toBe('reports/');
        });

        it('strips a leading slash hidden behind whitespace', () => {
            expect(normalizeKeyPrefix(' /team')).toBe('team/');
        });

        // As the backend does: one strip that alternates would leave '/team/'.
        it('strips alternating slashes and whitespace, Unicode spaces included', () => {
            expect(normalizeKeyPrefix('/ /team')).toBe('team/');
            expect(normalizeKeyPrefix('\u00A0/team')).toBe('team/');
            expect(normalizeKeyPrefix('\u0085/team')).toBe('team/');
        });

        it('treats blank as the whole bucket', () => {
            expect(normalizeKeyPrefix('   ')).toBe('');
            expect(normalizeKeyPrefix(null)).toBe('');
        });
    });

    describe('toTokenScope', () => {
        it('omits a blank bucket rather than sending one the server refuses', () => {
            expect(toTokenScope({ connectionId: 'c1', bucket: '  ', keyPrefix: null }))
                .toEqual({ connectionId: 'c1' });
        });

        it('carries a trimmed bucket and a normalised folder', () => {
            expect(toTokenScope({ connectionId: 'c1', bucket: ' media ', keyPrefix: '/team' }))
                .toEqual({ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' });
        });

        it('omits a blank folder', () => {
            expect(toTokenScope({ connectionId: 'c1', bucket: 'media', keyPrefix: '' }))
                .toEqual({ connectionId: 'c1', bucket: 'media' });
        });
    });

    describe('draftError', () => {
        it('requires a connection', () => {
            expect(draftError({ connectionId: null, bucket: null, keyPrefix: null })).toBe('connectionRequired');
        });

        // Without a bucket, a folder would mean that folder in every bucket at once.
        it('refuses a folder without a bucket', () => {
            expect(draftError({ connectionId: 'c1', bucket: '', keyPrefix: 'team' })).toBe('prefixNeedsBucket');
        });

        it('measures the folder after the trailing slash is added', () => {
            expect(draftError({ connectionId: 'c1', bucket: 'b', keyPrefix: 'x'.repeat(1023) })).toBeNull();
            expect(draftError({ connectionId: 'c1', bucket: 'b', keyPrefix: 'x'.repeat(1024) })).toBe('prefixTooLong');
        });

        // The server refuses it; read as blank it would silently widen the row to the whole bucket.
        it('refuses a folder of only slashes, but not an empty one', () => {
            expect(draftError({ connectionId: 'c1', bucket: 'b', keyPrefix: ' / ' })).toBe('prefixOnlySlashes');
            expect(draftError({ connectionId: 'c1', bucket: 'b', keyPrefix: '   ' })).toBeNull();
        });

        it('refuses a typed bucket holding a slash', () => {
            expect(draftError({ connectionId: 'c1', bucket: 'media/team', keyPrefix: null })).toBe('bucketHasSlash');
        });

        it('refuses a bucket name past 255 characters', () => {
            expect(draftError({ connectionId: 'c1', bucket: 'b'.repeat(256), keyPrefix: null })).toBe('bucketTooLong');
        });

        it('accepts a whole connection', () => {
            expect(draftError({ connectionId: 'c1', bucket: null, keyPrefix: null })).toBeNull();
        });
    });

    describe('duplicateIndexes', () => {
        // the server answers a repeated row with a 400 whose text the dialog never shows.
        it('flags rows the server would store as the same scope', () => {
            const duplicates = duplicateIndexes([
                { connectionId: 'c1', bucket: 'media', keyPrefix: 'team' },
                { connectionId: 'c1', bucket: 'media ', keyPrefix: '/team/' },
                { connectionId: 'c2', bucket: 'media', keyPrefix: 'team' },
            ]);
            expect([...duplicates]).toEqual([1]);
        });

        it('does not flag rows with no connection yet', () => {
            const duplicates = duplicateIndexes([
                { connectionId: null, bucket: null, keyPrefix: null },
                { connectionId: null, bucket: null, keyPrefix: null },
            ]);
            expect(duplicates.size).toBe(0);
        });
    });

    describe('tokenScopeLabel', () => {
        const names = { c1: 'Prod' };

        it('names a whole connection', () => {
            expect(tokenScopeLabel({ connectionId: 'c1' }, names)).toBe('Prod — Whole connection');
        });

        it('names a bucket', () => {
            expect(tokenScopeLabel({ connectionId: 'c1', bucket: 'media' }, names)).toBe('Prod — s3://media');
        });

        it('names a folder', () => {
            expect(tokenScopeLabel({ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }, names))
                .toBe('Prod — s3://media/team/');
        });

        // A deleted connection, or a share since revoked, still appears on the token's rows.
        it('says so when the connection is no longer listed', () => {
            expect(tokenScopeLabel({ connectionId: 'gone' }, names)).toBe('Unavailable connection — Whole connection');
        });

        // Not loaded is not gone: a fresh token on a new connection must not read as unavailable.
        it('says only "Connection" before the names are loaded', () => {
            expect(tokenScopeLabel({ connectionId: 'c1' }, null)).toBe('Connection — Whole connection');
        });
    });

    describe('sharedFloor', () => {
        const grant = (bucket: string, keyPrefix: string, permission: SharedScope['permission']): SharedScope => ({ shareId: `${bucket}/${keyPrefix}`, bucket, keyPrefix, permission });
        const at = (bucket: string | null, keyPrefix: string | null = null) => ({ connectionId: 'c1', bucket, keyPrefix });

        it('takes the level of the grant that covers the place', () => {
            expect(sharedFloor([grant('media', 'docs/', 'READ')], at('media', 'docs/reports')))
                .toEqual({ level: 'READ', partial: false });
        });

        // A key takes the strongest grant covering it: a FULL folder inside a READ bucket is FULL.
        it('lets a deeper, stronger grant answer for its own folder', () => {
            const grants = [grant('media', '', 'READ'), grant('media', 'team/', 'FULL')];
            expect(sharedFloor(grants, at('media', 'team/'))).toEqual({ level: 'FULL', partial: false });
            expect(sharedFloor(grants, at('media'))).toEqual({ level: 'READ', partial: true });
        });

        // Every key under team/private/ is also under the FULL team/, so nothing in the bucket is capped.
        it('lets a deeper grant be lifted by a stronger one above it, not only above the place', () => {
            const grants = [grant('media', 'team/', 'FULL'), grant('media', 'team/private/', 'READ')];
            expect(sharedFloor(grants, at('media'))).toEqual({ level: 'FULL', partial: false });
        });

        it('reports the weakest grant inside a wider place, and that the rest holds more', () => {
            const grants = [grant('media', 'open/', 'FULL'), grant('media', 'docs/', 'READ')];
            expect(sharedFloor(grants, at(null))).toEqual({ level: 'READ', partial: true });
        });

        it('says NONE where no grant reaches', () => {
            expect(sharedFloor([grant('media', 'docs/', 'FULL')], at('logs'))).toEqual({ level: 'NONE', partial: false });
        });

        it('treats a whole-connection grant as covering every place', () => {
            expect(sharedFloor([grant('', '', 'WRITE')], at('media', 'x/'))).toEqual({ level: 'WRITE', partial: false });
        });
    });
});
