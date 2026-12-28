import { toFolderId, toPlaceName } from './folder-id';

describe('toFolderId', () => {

    const UNSCOPED = { connectionId: 'c', rootId: 'b' };
    const SCOPED = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };

    it('converts an older relative prefix on an unscoped connection', () => {
        expect(toFolderId(UNSCOPED, 'docs')).toBe('docs/');
    });

    it('converts an older relative prefix on a scoped connection', () => {
        expect(toFolderId(SCOPED, 'docs')).toBe('team/docs/');
    });

    it('maps the empty prefix to the scope root', () => {
        expect(toFolderId(UNSCOPED, '')).toBe('');
        expect(toFolderId(SCOPED, '')).toBe('team/');
    });

    // Idempotent: a value already written in id form must survive re-reading, or the
    // store would double-prefix a little more on every navigation.
    it('leaves an id untouched', () => {
        expect(toFolderId(SCOPED, 'team/docs/')).toBe('team/docs/');
        expect(toFolderId(UNSCOPED, 'docs/')).toBe('docs/');
    });

    it('is idempotent under repetition', () => {
        const once = toFolderId(SCOPED, 'docs');
        expect(toFolderId(SCOPED, once)).toBe(once);
    });

    // A relative prefix that happens to start with the scope root is still relative.
    it('does not mistake a relative prefix for an id just because it shares the root text', () => {
        expect(toFolderId(SCOPED, 'team')).toBe('team/team/');
    });
});

describe('toPlaceName', () => {
    const SCOPED = { connectionId: 'c', rootId: 'media', rootPrefix: 'team/marketing/' };

    it('names a folder by its scope-relative path', () => {
        expect(toPlaceName(SCOPED, 'team/marketing/2026/')).toBe('2026');
    });

    it('names the scope root by its own folder, else the bucket', () => {
        expect(toPlaceName(SCOPED, 'team/marketing/')).toBe('marketing');
        expect(toPlaceName({ connectionId: 'c', rootId: 'media' }, '')).toBe('media');
    });

    it('does not name a root whose id is no name', () => {
        expect(toPlaceName({ connectionId: 'c', rootId: 'me', connector: 'zoom' }, '')).toBe('');
        expect(toPlaceName({ connectionId: 'c', rootId: 'x1', connector: 'drive', rootName: 'Team' }, '')).toBe('Team');
    });

    it('names an empty-named folder as itself, not as the root', () => {
        expect(toPlaceName(SCOPED, 'team/marketing//')).toBe('');
    });

    it('has no name where no root is open', () => {
        expect(toPlaceName({ connectionId: 'c', rootId: '' }, '')).toBe('');
    });
});
