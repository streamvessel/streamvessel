import { TestBed } from '@angular/core/testing';
import { ExplorerItem } from '../../common/explorer-item';
import { CompareSelection } from './compare-selection.service';

const SD = { connectionId: 'c', rootId: 'b' };

function file(id: string, lastModified?: string): ExplorerItem {
    return { id, parentId: '', name: id, displayPath: id, isFolder: false, extension: 'txt', lastModified };
}
const FOLDER: ExplorerItem = { id: 'docs/', parentId: '', name: 'docs', displayPath: 'docs/', isFolder: true, extension: '' };

describe('CompareSelection', () => {
    let selection: CompareSelection;

    beforeEach(() => {
        selection = TestBed.inject(CompareSelection);
    });

    it('offers Compare with on any other file once one is chosen, naming it', () => {
        expect(selection.canCompareWith(SD, file('b.txt'))).toBe(false);
        selection.select(SD, file('a.txt'));
        expect(selection.compareWithLabel()).toBe('Compare with \'a.txt\'');
        expect(selection.canCompareWith(SD, file('b.txt'))).toBe(true);
        expect(selection.canCompareWith({ connectionId: 'other', rootId: 'x' }, file('a.txt'))).toBe(true);
        expect(selection.canCompareWith(SD, file('a.txt'))).toBe(false);
        expect(selection.canCompareWith(SD, FOLDER)).toBe(false);
        expect(selection.pairWith(SD, file('b.txt'))?.left.item.id).toBe('a.txt');
    });

    it('never chooses a folder', () => {
        selection.select(SD, FOLDER);
        expect(selection.first).toBeNull();
    });

    it('pairs two selected files, older left, and refuses a folder among them', () => {
        const pair = selection.pairOf(SD, [file('new.txt', '2026-02-01'), file('old.txt', '2026-01-01')]);
        expect(pair?.left.item.id).toBe('old.txt');
        expect(selection.pairOf(SD, [file('a.txt'), FOLDER])).toBeNull();
    });

    it('says what the toolbar\'s Compare would open, or why not', () => {
        expect(selection.offer(SD, [])).toEqual({ reason: 'Select two files, or choose one with Select for compare first.' });
        expect(selection.offer(SD, [file('a.txt'), FOLDER])).toEqual({ reason: 'Only files can be compared.' });
        expect(selection.offer(SD, [file('a.txt'), file('b.txt')])).toEqual(expect.objectContaining({ label: 'Compare the two selected files' }));
        selection.select(SD, file('a.txt'));
        expect(selection.offer(SD, [file('b.txt')])).toEqual(expect.objectContaining({ label: 'Compare with \'a.txt\'' }));
    });

    it('keeps the toolbar\'s answer for a selection until it, the scope or the file chosen first changes', () => {
        const items = [file('b.txt')];
        const before = selection.offer(SD, items);
        expect(selection.offer(SD, items)).toBe(before);
        selection.select(SD, file('a.txt'));
        const after = selection.offer(SD, items);
        expect(after).not.toBe(before);
        expect(after).toEqual(expect.objectContaining({ label: 'Compare with \'a.txt\'' }));
        expect(selection.offer(SD, items)).toBe(after);
        expect(selection.offer({ connectionId: 'other', rootId: 'x' }, items)).not.toBe(after);
    });
});
