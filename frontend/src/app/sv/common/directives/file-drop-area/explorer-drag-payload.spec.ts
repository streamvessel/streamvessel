import { EXPLORER_DRAG_TYPE, parseExplorerDragPayload } from './explorer-drag-payload';

describe('parseExplorerDragPayload', () => {

    it('names a format the platform will not rewrite', () => {
        // Chromium lowercases the format on setData, so a mixed-case constant is
        // stored lowercase and every types.includes() comparison then misses.
        expect(EXPLORER_DRAG_TYPE).toBe(EXPLORER_DRAG_TYPE.toLowerCase());
    });

    it('reads back what a drag wrote', () => {
        const parsed = parseExplorerDragPayload(JSON.stringify({
            source: { connectionId: 'c', rootId: 'b' },
            items: [{ id: 'a.txt', parentId: '' }],
        }));

        expect(parsed!.source).toEqual({ connectionId: 'c', rootId: 'b' });
        expect(parsed!.items.length).toBe(1);
    });

    it('refuses text that is not JSON', () => {
        expect(parseExplorerDragPayload('copied from another app')).toBeNull();
    });

    it('refuses a payload with no source', () => {
        expect(parseExplorerDragPayload(JSON.stringify({ items: [] }))).toBeNull();
    });

    it('refuses a source that does not name a storage', () => {
        expect(parseExplorerDragPayload(JSON.stringify({
            source: { connectionId: 7, rootId: 'b' }, items: [],
        }))).toBeNull();
    });

    it('refuses a payload whose items are not a list', () => {
        expect(parseExplorerDragPayload(JSON.stringify({
            source: { connectionId: 'c', rootId: 'b' }, items: 'a.txt',
        }))).toBeNull();
    });

    // The destination must not learn what the source claimed it was allowed to do.
    it('keeps only the fields that identify the storage', () => {
        const parsed = parseExplorerDragPayload(JSON.stringify({
            source: { connectionId: 'c', rootId: 'b', rootPrefix: 'team/',
                permission: 'FULL', canManageAccess: true, connector: 'drive' },
            items: [],
        }));

        expect(parsed!.source).toEqual({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/' });
    });

    it('keeps This PC\'s connector for This PC alone, so a drag out of it is not read as S3', () => {
        const parse = (source: object) => parseExplorerDragPayload(JSON.stringify({ source, items: [] }))!.source;

        expect(parse({ connectionId: 'this-pc', rootId: 'home', connector: 'disk' }))
            .toEqual({ connectionId: 'this-pc', rootId: 'home', connector: 'disk' });
        expect(parse({ connectionId: 'c', rootId: 'home', connector: 'disk' })).toEqual({ connectionId: 'c', rootId: 'home' });
        expect(parse({ connectionId: 'this-pc', rootId: 'home', connector: 'webdav' })).toEqual({ connectionId: 'this-pc', rootId: 'home' });
    });
});
