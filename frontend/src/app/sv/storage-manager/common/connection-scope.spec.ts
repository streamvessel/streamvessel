import { sameStorage, scopedStorageKey, storageRef, toAbsoluteKey, toRelativeKey } from './connection-scope';

describe('toRelativeKey', () => {
    it('strips the root prefix from an absolute key', () => {
        expect(toRelativeKey({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' }, 'team/docs/a/b.txt'))
            .toBe('a/b.txt');
    });
    it('returns the key unchanged when the connection is not scoped', () => {
        expect(toRelativeKey({ connectionId: 'c', rootId: 'b' }, 'a/b.txt')).toBe('a/b.txt');
    });
    it('returns the key unchanged when it does not start with the root prefix', () => {
        expect(toRelativeKey({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' }, 'other/b.txt'))
            .toBe('other/b.txt');
    });
    it('round-trips with toAbsoluteKey', () => {
        const sd = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };
        expect(toRelativeKey(sd, toAbsoluteKey(sd, 'a/b.txt'))).toBe('a/b.txt');
    });
});

describe('toAbsoluteKey', () => {
    it('returns relative key when unscoped', () => {
        expect(toAbsoluteKey({ connectionId: 'c', rootId: 'b' }, 'a/b')).toBe('a/b');
        expect(toAbsoluteKey({ connectionId: 'c', rootId: 'b' }, '')).toBe('');
    });
    it('prepends rootPrefix when scoped', () => {
        const sd = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };
        expect(toAbsoluteKey(sd, 'sub/file.txt')).toBe('team/sub/file.txt');
        expect(toAbsoluteKey(sd, '')).toBe('team/');
    });
});

// Nothing guarantees the trailing slash — the connection form normalizes what it
// saves, importing a connections JSON does not — so both spellings have to mean the
// same scope.
describe('a rootPrefix that is missing its trailing slash', () => {
    const sloppy = { connectionId: 'c', rootId: 'b', rootPrefix: 'invoices/2025' };

    // What emptied the tree-table: '/Q1/' leads with an empty path component, and
    // addNewS3ObjectToTree bails on that.
    it('strips the whole scope, leaving no leading slash', () => {
        expect(toRelativeKey(sloppy, 'invoices/2025/Q1/')).toBe('Q1/');
        expect(toRelativeKey(sloppy, 'invoices/2025/Q1/invoice-001.pdf')).toBe('Q1/invoice-001.pdf');
    });

    // The quieter half: bare concatenation wrote 'invoices/2025report.txt' for
    // create-folder / upload at the scope root.
    it('separates the scope from the key it is joined to', () => {
        expect(toAbsoluteKey(sloppy, 'report.txt')).toBe('invoices/2025/report.txt');
        expect(toAbsoluteKey(sloppy, '')).toBe('invoices/2025/');
    });

    // The slash is what makes the scope a path boundary, not a string prefix:
    // 'teamwork/x.txt' used to slice to 'work/x.txt'.
    it('does not strip a scope that is only a textual prefix of the key', () => {
        expect(toRelativeKey({ connectionId: 'c', rootId: 'b', rootPrefix: 'team' }, 'teamwork/x.txt'))
            .toBe('teamwork/x.txt');
    });
});

describe('sameStorage', () => {

    it('is true for the same connection and bucket', () => {
        expect(sameStorage({ connectionId: 'c', rootId: 'b' }, { connectionId: 'c', rootId: 'b' })).toBe(true);
    });

    it('is false for the same bucket on a different connection', () => {
        expect(sameStorage({ connectionId: 'c1', rootId: 'b' }, { connectionId: 'c2', rootId: 'b' })).toBe(false);
    });

    it('is false for a different bucket on the same connection', () => {
        expect(sameStorage({ connectionId: 'c', rootId: 'b1' }, { connectionId: 'c', rootId: 'b2' })).toBe(false);
    });

    it('is false when either side is null', () => {
        expect(sameStorage(null, { connectionId: 'c', rootId: 'b' })).toBe(false);
        expect(sameStorage({ connectionId: 'c', rootId: 'b' }, null)).toBe(false);
    });

    it('is false when either side is undefined', () => {
        expect(sameStorage(undefined, { connectionId: 'c', rootId: 'b' })).toBe(false);
        expect(sameStorage({ connectionId: 'c', rootId: 'b' }, undefined)).toBe(false);
    });
});

describe('storageRef', () => {

    const scope = {
        connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/',
        connector: 'drive' as const, permission: 'READ' as const, canManageAccess: true,
    };

    // Exact, not objectContaining, so this fails both ways: dropping rootPrefix leaves
    // sameScopedStorage comparing '' against the view's real prefix, and any permission
    // riding along would outlive the operation that read it.
    it('keeps identity whole and carries nothing else', () => {
        expect(storageRef(scope)).toEqual({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' });
    });
});

describe('scopedStorageKey', () => {
    it('is one key for a scope root with or without its slash, as sameScopedStorage has it', () => {
        expect(scopedStorageKey({ connectionId: 'c', rootId: 'b', rootPrefix: 'team' }))
            .toBe(scopedStorageKey({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/' }));
    });

    it('tells scopes, buckets and connections apart', () => {
        const key = scopedStorageKey({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/' });
        expect(scopedStorageKey({ connectionId: 'c', rootId: 'b' })).not.toBe(key);
        expect(scopedStorageKey({ connectionId: 'c', rootId: 'other', rootPrefix: 'team/' })).not.toBe(key);
        expect(scopedStorageKey({ connectionId: 'd', rootId: 'b', rootPrefix: 'team/' })).not.toBe(key);
    });
});
