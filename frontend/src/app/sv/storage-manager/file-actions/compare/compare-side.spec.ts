import { ExplorerItem } from '../../common/explorer-item';
import { compareSide, pairSelected, sameFile, swapped } from './compare-side';

const SD = { connectionId: 'c', rootId: 'b' };
const OTHER = { connectionId: 'd', rootId: 'b' };

function file(id: string, lastModified?: string): ExplorerItem {
    return { id, parentId: '', name: id, displayPath: id, isFolder: false, extension: 'txt', lastModified };
}

describe('compare sides', () => {
    it('puts the older of two selected files on the left, whichever was opened', () => {
        const older = compareSide(SD, file('old.txt', '2026-01-01T00:00:00Z'));
        const newer = compareSide(SD, file('new.txt', '2026-02-01T00:00:00Z'));
        expect(pairSelected(newer, older, newer)).toEqual({ left: older, right: newer });
        expect(pairSelected(older, newer, older)).toEqual({ left: older, right: newer });
    });

    it('puts the row the menu opened on right when a date is missing', () => {
        const a = compareSide(SD, file('a.txt'));
        const b = compareSide(SD, file('b.txt', '2026-02-01T00:00:00Z'));
        expect(pairSelected(a, b, a)).toEqual({ left: b, right: a });
        expect(pairSelected(a, b, b)).toEqual({ left: a, right: b });
    });

    it('keeps the order on screen for equal dates', () => {
        const a = compareSide(SD, file('a.txt', '2026-01-01T00:00:00Z'));
        const b = compareSide(SD, file('b.txt', '2026-01-01T00:00:00Z'));
        expect(pairSelected(a, b)).toEqual({ left: a, right: b });
    });

    it('tells one file from the same key elsewhere', () => {
        expect(sameFile(compareSide(SD, file('a.txt')), compareSide(SD, file('a.txt')))).toBe(true);
        expect(sameFile(compareSide(SD, file('a.txt')), compareSide(OTHER, file('a.txt')))).toBe(false);
        expect(sameFile(compareSide(SD, file('a.txt')), compareSide({ ...SD, rootPrefix: 'x/' }, file('a.txt')))).toBe(false);
    });

    it('swaps the sides', () => {
        const pair = { left: compareSide(SD, file('a.txt')), right: compareSide(SD, file('b.txt')) };
        expect(swapped(pair)).toEqual({ left: pair.right, right: pair.left });
    });
});
