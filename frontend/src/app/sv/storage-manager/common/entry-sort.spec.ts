import { compareEntries, defaultOrder, isSortableField, SortableEntry } from './entry-sort';

// Folders carry extension 'Folder' in the tree and '' in the Explorer. Both are
// represented here so the grouping rule is proven independent of that field.
const file = (name: string, over: Partial<SortableEntry> = {}): SortableEntry => ({ name, isFolder: false, extension: '', ...over });
const treeDir = (name: string): SortableEntry => ({ name, isFolder: true, extension: 'Folder' });
const webDir = (name: string, over: Partial<SortableEntry> = {}): SortableEntry => ({ name, isFolder: true, extension: '', ...over });

const sortBy = (field: string, order: number, rows: SortableEntry[]): string[] => [...rows].sort((a, b) => compareEntries(field, a, b, order)).map(r => r.name);

describe('isSortableField', () => {
    it('accepts the four sortable columns', () => {
        expect(isSortableField('name')).toBe(true);
        expect(isSortableField('extension')).toBe(true);
        expect(isSortableField('size')).toBe(true);
        expect(isSortableField('lastModified')).toBe(true);
    });

    it('rejects the blank actions column and anything else', () => {
        expect(isSortableField('actions')).toBe(false);
        expect(isSortableField('')).toBe(false);
    });
});

describe('compareEntries — unknown field (rule 0)', () => {
    // The tree-table puts [ttSortableColumn] on EVERY <th>, including the blank
    // `actions` column. Without this guard the folder-grouping rule would fire
    // before any field check and clicking that empty header would reorder rows.
    it('returns 0 for an unsortable field, even across a folder/file boundary', () => {
        expect(compareEntries('actions', treeDir('dir'), file('a.txt'), 1)).toBe(0);
        expect(compareEntries('actions', file('a.txt'), treeDir('dir'), -1)).toBe(0);
    });

    it('leaves row order untouched when sorted by an unsortable field', () => {
        const rows = [file('z.txt'), treeDir('dir'), file('a.txt')];
        expect(sortBy('actions', 1, rows)).toEqual(['z.txt', 'dir', 'a.txt']);
    });
});

describe('compareEntries — folder grouping (rule 1)', () => {
    it('places a folder before a file when ascending, whichever argument it is', () => {
        expect(compareEntries('size', treeDir('dir'), file('f'), 1)).toBeLessThan(0);
        expect(compareEntries('size', file('f'), treeDir('dir'), 1)).toBeGreaterThan(0);
    });

    it('places a folder after a file when descending, whichever argument it is', () => {
        expect(compareEntries('size', treeDir('dir'), file('f'), -1)).toBeGreaterThan(0);
        expect(compareEntries('size', file('f'), treeDir('dir'), -1)).toBeLessThan(0);
    });

    it('groups folders on the extension column regardless of their extension value', () => {
        // Regression: folders used to sort by their literal 'Folder' extension,
        // landing them among real extensions at the "F" position.
        const rows = [file('a.avi', { extension: 'avi' }), treeDir('zeta'), file('m.mp4', { extension: 'mp4' })];
        expect(sortBy('extension', 1, rows)).toEqual(['zeta', 'a.avi', 'm.mp4']);
        expect(sortBy('extension', 1, [webDir('zeta'), file('a.avi', { extension: 'avi' })]))
            .toEqual(['zeta', 'a.avi']);
    });
});

describe('compareEntries — name column (rule 2)', () => {
    it('puts folders first then files, each A-Z, when ascending', () => {
        const rows = [file('z.txt'), treeDir('zebra'), file('a.txt'), treeDir('apple')];
        expect(sortBy('name', 1, rows)).toEqual(['apple', 'zebra', 'a.txt', 'z.txt']);
    });

    // On the name column the WHOLE comparison reverses, folder names included.
    it('reverses everything when descending: files Z-A first, then folders Z-A', () => {
        const rows = [file('z.txt'), treeDir('zebra'), file('a.txt'), treeDir('apple')];
        expect(sortBy('name', -1, rows)).toEqual(['z.txt', 'a.txt', 'zebra', 'apple']);
    });

    it('keeps folders grouped when descending rather than interleaving them', () => {
        const rows = [treeDir('mid'), file('aaa.txt'), file('zzz.txt')];
        expect(sortBy('name', -1, rows)).toEqual(['zzz.txt', 'aaa.txt', 'mid']);
    });
});

describe('compareEntries — folders inside the block (rule 3)', () => {
    it('sorts two folders A-Z when ascending', () => {
        expect(compareEntries('size', treeDir('alpha'), treeDir('beta'), 1)).toBeLessThan(0);
    });

    // Deliberate: only the name column reverses folder names. On the other three
    // columns folders keep a stable A-Z order in both directions.
    it('keeps two folders A-Z when descending rather than reversing them', () => {
        expect(compareEntries('size', treeDir('alpha'), treeDir('beta'), -1)).toBeLessThan(0);
        expect(compareEntries('extension', treeDir('alpha'), treeDir('beta'), -1)).toBeLessThan(0);
        expect(compareEntries('lastModified', treeDir('alpha'), treeDir('beta'), -1)).toBeLessThan(0);
    });
});

describe('compareEntries — extension column (rule 4)', () => {
    it('orders two files by extension, reversing when descending', () => {
        const avi = file('a.avi', { extension: 'avi' });
        const mp4 = file('m.mp4', { extension: 'mp4' });
        expect(compareEntries('extension', avi, mp4, 1)).toBeLessThan(0);
        expect(compareEntries('extension', mp4, avi, 1)).toBeGreaterThan(0);
        expect(compareEntries('extension', avi, mp4, -1)).toBeGreaterThan(0);
        expect(compareEntries('extension', mp4, avi, -1)).toBeLessThan(0);
    });

    it('breaks a shared-extension tie by name, A-Z in both directions', () => {
        const a = file('a.txt', { extension: 'txt' });
        const b = file('b.txt', { extension: 'txt' });
        expect(compareEntries('extension', a, b, 1)).toBeLessThan(0);
        expect(compareEntries('extension', b, a, 1)).toBeGreaterThan(0);
        expect(compareEntries('extension', a, b, -1)).toBeLessThan(0);
    });
});

describe('compareEntries — size column (rule 4, ported from sizeComparator)', () => {
    it('orders a smaller file before a larger one when ascending', () => {
        expect(compareEntries('size', file('a', { size: 1 }), file('b', { size: 100 }), 1)).toBeLessThan(0);
        expect(compareEntries('size', file('b', { size: 100 }), file('a', { size: 1 }), 1)).toBeGreaterThan(0);
    });

    it('reverses file order when descending', () => {
        expect(compareEntries('size', file('a', { size: 1 }), file('b', { size: 100 }), -1)).toBeGreaterThan(0);
        expect(compareEntries('size', file('b', { size: 100 }), file('a', { size: 1 }), -1)).toBeLessThan(0);
    });

    it('breaks an equal-size tie by name, A-Z in both directions', () => {
        expect(compareEntries('size', file('a', { size: 5 }), file('b', { size: 5 }), 1)).toBeLessThan(0);
        expect(compareEntries('size', file('b', { size: 5 }), file('a', { size: 5 }), 1)).toBeGreaterThan(0);
        expect(compareEntries('size', file('a', { size: 5 }), file('b', { size: 5 }), -1)).toBeLessThan(0);
    });

    // Regression guard: a folder row carries size: undefined. Subtracting it
    // produced NaN, which makes the entire sort result unspecified.
    it('never returns NaN when a row has no size', () => {
        expect(compareEntries('size', file('missing'), file('f', { size: 10 }), 1)).not.toBeNaN();
        expect(compareEntries('size', file('f', { size: 10 }), file('missing'), 1)).not.toBeNaN();
        expect(compareEntries('size', webDir('dir'), file('f', { size: 10 }), 1)).not.toBeNaN();
    });

    it('orders files by size, not by insertion order', () => {
        const rows = [file('mid', { size: 50 }), file('big', { size: 900 }), file('small', { size: 1 })];
        expect(sortBy('size', 1, rows)).toEqual(['small', 'mid', 'big']);
    });

    it('puts folders on top A-Z and files smallest-first when ascending', () => {
        const rows = [file('big', { size: 900 }), webDir('zeta'), file('small', { size: 1 }), webDir('alpha')];
        expect(sortBy('size', 1, rows)).toEqual(['alpha', 'zeta', 'small', 'big']);
    });

    it('moves folders to the bottom but keeps them A-Z, files largest-first, when descending', () => {
        const rows = [file('small', { size: 1 }), webDir('zeta'), file('big', { size: 900 }), webDir('alpha')];
        expect(sortBy('size', -1, rows)).toEqual(['big', 'small', 'alpha', 'zeta']);
    });
});

describe('compareEntries — lastModified column (rule 4, ported from dateComparator)', () => {
    const MAR = 'Sat Mar 01 2025 00:00:00 GMT+0000';
    const DEC = 'Mon Dec 01 2025 00:00:00 GMT+0000';

    // Lexicographically 'D' < 'M', which is the WRONG chronological order —
    // this pins the comparison to the actual instant.
    it('sorts chronologically, not lexicographically', () => {
        expect(sortBy('lastModified', 1, [file('dec', { lastModified: DEC }), file('mar', { lastModified: MAR })]))
            .toEqual(['mar', 'dec']);
    });

    it('reverses chronological order when descending', () => {
        expect(sortBy('lastModified', -1, [file('mar', { lastModified: MAR }), file('dec', { lastModified: DEC })]))
            .toEqual(['dec', 'mar']);
    });

    it('treats equivalent instants as tied and breaks by name', () => {
        const a = file('a', { lastModified: '2024-01-01T00:00:00.000Z' });
        const b = file('b', { lastModified: '2024-01-01T00:00:00Z' });
        expect(compareEntries('lastModified', a, b, 1)).toBeLessThan(0);
        expect(compareEntries('lastModified', b, a, 1)).toBeGreaterThan(0);
    });

    it('keeps an undated FILE last in both directions', () => {
        const rows = [file('none'), file('dec', { lastModified: DEC })];
        expect(sortBy('lastModified', 1, rows)).toEqual(['dec', 'none']);
        expect(sortBy('lastModified', -1, rows)).toEqual(['dec', 'none']);
    });

    it('breaks a two-undated-files tie by name', () => {
        expect(compareEntries('lastModified', file('a'), file('b', { lastModified: '' }), 1)).toBeLessThan(0);
        expect(compareEntries('lastModified', file('b', { lastModified: '' }), file('a'), 1)).toBeGreaterThan(0);
    });

    // Folders reach the grouping rule before the date sentinel, so an undated
    // folder rides to the TOP ascending rather than being pinned to the bottom.
    it('groups undated folders by direction, not by the missing-date sentinel', () => {
        const rows = [file('dec', { lastModified: DEC }), webDir('dir')];
        expect(sortBy('lastModified', 1, rows)).toEqual(['dir', 'dec']);
        expect(sortBy('lastModified', -1, rows)).toEqual(['dec', 'dir']);
    });

    // The sortBy test above only ever calls the comparator with the undated row
    // first; this pins the sentinel in both argument orders and both directions.
    it('keeps a missing date last regardless of argument order or direction', () => {
        const none = file('none');
        const dec = file('dec', { lastModified: DEC });
        expect(compareEntries('lastModified', none, dec, 1)).toBeGreaterThan(0);
        expect(compareEntries('lastModified', dec, none, 1)).toBeLessThan(0);
        expect(compareEntries('lastModified', none, dec, -1)).toBeGreaterThan(0);
        expect(compareEntries('lastModified', dec, none, -1)).toBeLessThan(0);
    });

    it('treats an empty-string date as missing rather than as an early instant', () => {
        const empty = file('empty', { lastModified: '' });
        const dec = file('dec', { lastModified: DEC });
        expect(compareEntries('lastModified', empty, dec, 1)).toBeGreaterThan(0);
        expect(compareEntries('lastModified', dec, empty, 1)).toBeLessThan(0);
    });
});

describe('compareEntries — total order (rule 5)', () => {
    // The regression this guards: ties used to return 0, so tied rows kept
    // whatever order the array already had — an order no view controls, so the
    // same data could render differently in each.
    const txt = (name: string): SortableEntry => ({ name, isFolder: false, extension: 'txt', size: 5, lastModified: '2026-01-01T00:00:00Z' });

    (['extension', 'size', 'lastModified'] as const).forEach(field => {
        [1, -1].forEach(order => {
            it(`orders fully-tied rows identically regardless of input order (${field}, order ${order})`, () => {
                const forward = [txt('a'), txt('b'), txt('c')]
                    .sort((x, y) => compareEntries(field, x, y, order)).map(r => r.name);
                const reversed = [txt('c'), txt('b'), txt('a')]
                    .sort((x, y) => compareEntries(field, x, y, order)).map(r => r.name);
                expect(forward).toEqual(reversed);
                expect(forward).toEqual(['a', 'b', 'c']);
            });
        });
    });

    it('still lets the primary column win over the name tiebreak', () => {
        const rows = [
            { name: 'a', isFolder: false, extension: 'txt', size: 900 },
            { name: 'b', isFolder: false, extension: 'txt', size: 1 },
        ] as SortableEntry[];
        expect([...rows].sort((x, y) => compareEntries('size', x, y, 1)).map(r => r.name)).toEqual(['b', 'a']);
    });
});

describe('defaultOrder', () => {
    const inDefaultOrder = (rows: SortableEntry[]): string[] => [...rows].sort(defaultOrder).map(r => r.name);

    it('puts a ranked row ahead of an unranked one', () => {
        expect(inDefaultOrder([file('a'), file('z', { rank: 7 })])).toEqual(['z', 'a']);
    });

    it('orders two ranked rows by rank rather than by name', () => {
        expect(inDefaultOrder([file('a', { rank: 2 }), file('z', { rank: 1 })])).toEqual(['z', 'a']);
    });

    // The falsy-test trap: `if (a.rank)` treats rank 0 as absent, which is exactly the
    // row every ranked listing wants first.
    it('treats rank 0 as a rank, ahead of rank 1 and of no rank', () => {
        expect(inDefaultOrder([file('a', { rank: 1 }), file('z', { rank: 0 })])).toEqual(['z', 'a']);
        expect(inDefaultOrder([file('a'), file('z', { rank: 0 })])).toEqual(['z', 'a']);
    });

    it('keeps folders above files, and ranks within each block separately', () => {
        const rows = [webDir('b'), file('x', { rank: 0 }), webDir('a', { rank: 5 }), file('y')];
        expect(inDefaultOrder(rows)).toEqual(['a', 'b', 'x', 'y']);
    });

    it('breaks a tie between equal ranks by name', () => {
        expect(inDefaultOrder([file('z', { rank: 3 }), file('a', { rank: 3 })])).toEqual(['a', 'z']);
    });

    // A rank that is not a number compares false against everything, including itself, so
    // one of them would leave the whole sort unspecified rather than merely misordered.
    it('treats a rank that is not a number as no rank at all', () => {
        expect(inDefaultOrder([file('z'), file('a', { rank: Number.NaN })])).toEqual(['a', 'z']);
        expect(inDefaultOrder([file('z', { rank: 0 }), file('a', { rank: Number.NaN })])).toEqual(['z', 'a']);
    });

    // Every S3 and Drive listing. Subtracting two absent ranks would give NaN and leave
    // the whole sort unspecified rather than merely wrong.
    it('leaves a listing where nothing is ranked in plain name order', () => {
        const rows = [webDir('Zebra'), file('notes.txt'), file('Apple.txt'), webDir('apple')];
        expect(inDefaultOrder(rows)).toEqual(sortBy('name', 1, rows));
        expect(inDefaultOrder(rows)).toEqual(['apple', 'Zebra', 'Apple.txt', 'notes.txt']);
    });
});

describe('compareEntries — a chosen column ignores rank', () => {
    it('orders by the chosen column alone, leaving the ranks out of it', () => {
        const rows = [file('b', { size: 2, rank: 0 }), file('a', { size: 1, rank: 9 })];
        expect(sortBy('name', 1, rows)).toEqual(['a', 'b']);
        expect(sortBy('size', 1, rows)).toEqual(['a', 'b']);
    });
});
