import { opaqueConnector } from './opaque-connector';

describe('opaqueConnector', () => {

    const SD = { connectionId: 'c', rootId: 'b' };

    // The whole point: S3 cannot express this, so nothing else can test it.
    it('holds two folders with the same name in one parent, under different ids', () => {
        const p = opaqueConnector([
            { id: 'n1', parentId: '', name: 'Reports', isFolder: true },
            { id: 'n2', parentId: '', name: 'Reports', isFolder: true },
        ]);

        let rows: any[] = [];
        p.listItems(SD, '').subscribe(r => rows = r.rows);

        expect(rows.map(r => r.id)).toEqual(['n1', 'n2']);
        expect(rows.map(r => r.name)).toEqual(['Reports', 'Reports']);
    });

    it('lists only the children of the requested parent', () => {
        const p = opaqueConnector([
            { id: 'n1', parentId: '', name: 'a', isFolder: true },
            { id: 'n2', parentId: 'n1', name: 'inner.txt', isFolder: false },
        ]);

        let rows: any[] = [];
        p.listItems(SD, 'n1').subscribe(r => rows = r.rows);

        expect(rows.map(r => r.id)).toEqual(['n2']);
    });

    it('returns the root-first ancestor chain', () => {
        const p = opaqueConnector([
            { id: 'n1', parentId: '', name: 'a', isFolder: true },
            { id: 'n2', parentId: 'n1', name: 'b', isFolder: true },
        ]);

        let chain: any[] = [];
        p.ancestors(SD, 'n2').subscribe(c => chain = c);

        expect(chain.map(i => i.id)).toEqual(['', 'n1', 'n2']);
    });

    // A name containing '/' must survive as one item, not split into a phantom folder.
    it('keeps a slash inside a name', () => {
        const p = opaqueConnector([
            { id: 'n1', parentId: '', name: 'a/b.txt', isFolder: false },
        ]);

        let rows: any[] = [];
        p.listItems(SD, '').subscribe(r => rows = r.rows);

        expect(rows.length).toBe(1);
        expect(rows[0].name).toBe('a/b.txt');
    });
});
