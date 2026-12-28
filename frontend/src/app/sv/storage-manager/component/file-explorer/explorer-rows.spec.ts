import { ExplorerItem } from '../../common/explorer-item';
import { appendPage, removeRow, upsertRow } from './explorer-rows';

const folder = (name: string): ExplorerItem => ({
    id: `${name}/`, parentId: '', name, displayPath: `${name}/`, isFolder: true, extension: '',
});
const file = (name: string, size = 1): ExplorerItem => ({
    id: name, parentId: '', name, displayPath: name, isFolder: false,
    extension: name.split('.').pop()!, size, lastModified: 'x',
});

describe('explorer-rows', () => {

    // compareEntries rule 1: folders group above files on every column. Inserting by
    // name alone would put b.txt above the 'zeta' folder.
    it('inserts a file below the folders, not in plain name order', () => {
        const rows = [folder('zeta'), file('a.txt')];
        expect(upsertRow(rows, file('b.txt')).map(r => r.name))
            .toEqual(['zeta', 'a.txt', 'b.txt']);
    });

    it('inserts a folder among the folders', () => {
        const rows = [folder('alpha'), folder('zeta'), file('a.txt')];
        expect(upsertRow(rows, folder('mid')).map(r => r.name))
            .toEqual(['alpha', 'mid', 'zeta', 'a.txt']);
    });

    it('inserts an unranked row after the ranked ones', () => {
        const rows = [{ ...file('z.txt'), rank: 0 }, { ...file('m.txt'), rank: 1 }];
        expect(upsertRow(rows, file('a.txt')).map(r => r.name))
            .toEqual(['z.txt', 'm.txt', 'a.txt']);
    });

    // Rank decides where a row sits, so a listing that re-ranks one has changed it even
    // when every other field matches. A replaced row keeps its place, as it always has.
    it('takes a row whose rank is the only thing that changed', () => {
        const rows = [{ ...file('z.txt'), rank: 5 }];

        const next = upsertRow(rows, { ...file('z.txt'), rank: 9 });

        expect(next).not.toBe(rows);
        expect(next[0].rank).toBe(9);
    });

    // A file brought back from Show deleted keeps its size and date: only the mark changes.
    it('takes a row that is no longer deleted', () => {
        const rows: ExplorerItem[] = [{ ...file('a.txt'), deleted: true }];

        const next = upsertRow(rows, file('a.txt'));

        expect(next).not.toBe(rows);
        expect(next[0].deleted).toBeUndefined();
    });

    it('replaces a row of the same id rather than duplicating it', () => {
        const rows = [file('a.txt', 1)];
        const next = upsertRow(rows, file('a.txt', 999));
        expect(next.length).toBe(1);
        expect(next[0].size).toBe(999);
    });

    // A folder paste reports the same entry once per object. A fresh array each time
    // would re-render the table for every one of them.
    it('returns the identical array when the row is already there unchanged', () => {
        const rows = [folder('photos'), file('a.txt')];
        expect(upsertRow(rows, folder('photos'))).toBe(rows);
    });

    it('drops a row by id', () => {
        const rows = [folder('photos'), file('a.txt')];
        expect(removeRow(rows, 'a.txt').map(r => r.name)).toEqual(['photos']);
    });

    it('returns the identical array when the id is absent', () => {
        const rows = [file('a.txt')];
        expect(removeRow(rows, 'nope.txt')).toBe(rows);
    });

    it('gives a brand-new row the folder level when it has none', () => {
        expect(upsertRow([], file('new.txt'), 'WRITE')[0].permission).toBe('WRITE');
    });

    it('gives a replaced row the folder level when neither side has one', () => {
        const rows = [file('a.txt', 1)];

        expect(upsertRow(rows, file('a.txt', 999), 'WRITE')[0].permission).toBe('WRITE');
    });

    it('puts the level on the replaced row ahead of the folder level', () => {
        const rows = [{ ...file('a.txt', 1), permission: 'READ' as const }];

        expect(upsertRow(rows, file('a.txt', 999), 'FULL')[0].permission).toBe('READ');
    });

    it('does not widen a browse-only row to the folder level', () => {
        const rows = [{ ...file('a.txt', 1), permission: 'NONE' as const }];

        expect(upsertRow(rows, file('a.txt', 999), 'FULL')[0].permission).toBe('NONE');
    });

    // Optimistically spliced rows (upload, paste, create folder) carry no permission
    // until a real listing arrives, and differ from the corrected row in nothing else.
    it('replaces a row whose permission changed and nothing else', () => {
        const rows = [file('a.txt')];

        const next = upsertRow(rows, { ...rows[0], permission: 'READ' });

        expect(next).not.toBe(rows);
        expect(next[0].permission).toBe('READ');
    });

    // Re-uploading over an existing file splices a synthesised row with no level. Taking
    // it at face value would drop the listing's answer and read as the connection
    // maximum, so the greyed controls would go live until the next listing.
    it('keeps the known level when the incoming row has none', () => {
        const rows = [{ ...file('a.txt', 1), permission: 'READ' as const }];

        const next = upsertRow(rows, file('a.txt', 999));

        expect(next[0].size, 'the rest of the row must still be replaced').toBe(999);
        expect(next[0].permission).toBe('READ');
    });

    it('returns the identical array when only the absent level differed', () => {
        const rows = [{ ...file('a.txt'), permission: 'READ' as const }];

        expect(upsertRow(rows, file('a.txt'))).toBe(rows);
    });

    // The other direction: a listing reporting a genuinely different level must land,
    // or a widened or narrowed grant would never reach the gate.
    it('takes a level the incoming row does carry', () => {
        const rows = [{ ...file('a.txt'), permission: 'FULL' as const }];

        const next = upsertRow(rows, { ...file('a.txt'), permission: 'READ' });

        expect(next).not.toBe(rows);
        expect(next[0].permission).toBe('READ');
    });

    // Nothing to preserve: an unstamped row replacing an unstamped one still changes
    // nothing, so the array identity that spares the table a re-render must survive.
    it('returns the identical array when neither row carries a level', () => {
        const rows = [file('a.txt')];

        expect(upsertRow(rows, file('a.txt'))).toBe(rows);
    });
});

describe('appendPage', () => {
    const item = (name: string, isFolder = false): ExplorerItem => ({ id: `p/${name}${isFolder ? '/' : ''}`, parentId: 'p/', name, displayPath: name, isFolder, extension: '' });

    it('adds a later page in listing order, folders first', () => {
        const rows = appendPage([item('b.txt')], [item('a.txt'), item('dir', true)]);
        expect(rows.map(r => r.name)).toEqual(['dir', 'a.txt', 'b.txt']);
    });

    it('does not double a row an upload put on screen before its page arrived', () => {
        const uploaded = item('c.txt');
        const rows = appendPage([item('a.txt'), uploaded], [item('c.txt'), item('d.txt')]);
        expect(rows.map(r => r.name)).toEqual(['a.txt', 'c.txt', 'd.txt']);
        expect(rows[1]).toBe(uploaded);
    });

    it('returns the same array when the page adds nothing', () => {
        const rows = [item('a.txt')];
        expect(appendPage(rows, [])).toBe(rows);
        expect(appendPage(rows, [item('a.txt')])).toBe(rows);
    });
});
