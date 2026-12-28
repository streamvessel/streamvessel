import { ExplorerClipboardService } from './explorer-clipboard.service';
import { ExplorerItem, parentOf } from '../../common/explorer-item';

const sd = { connectionId: 'c', rootId: 'b' } as any;
const file = (key: string): ExplorerItem => ({ id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop(), isFolder: false, extension: '' });

describe('ExplorerClipboardService', () => {
    let service: ExplorerClipboardService;

    beforeEach(() => { service = new ExplorerClipboardService(); });

    it('starts empty', () => {
        expect(service.contents).toBeNull();
    });

    it('holds what was copied, with the storage it came from', () => {
        service.set(sd, [file('a/x.txt')], 'copy');

        expect(service.contents).toEqual({
            storageDescriptor: sd, items: [file('a/x.txt')], action: 'copy',
        });
    });

    it('replaces rather than accumulates', () => {
        service.set(sd, [file('a/x.txt')], 'copy');
        service.set(sd, [file('a/y.txt')], 'move');

        expect(service.contents.items).toEqual([file('a/y.txt')]);
        expect(service.contents.action).toBe('move');
    });

    it('clears', () => {
        service.set(sd, [file('a/x.txt')], 'copy');

        service.clear();

        expect(service.contents).toBeNull();
    });

    it('replays the current contents to a late subscriber', () => {
        service.set(sd, [file('a/x.txt')], 'move');
        let seen: any;

        service.contents$.subscribe(c => seen = c);

        expect(seen.items).toEqual([file('a/x.txt')]);
    });

    describe('forget', () => {
        const sd = { connectionId: 'c', rootId: 'b' };
        const at = (id: string): ExplorerItem => ({
            id, parentId: parentOf(id), displayPath: id,
            name: id.replace(/\/$/, '').split('/').pop()!, isFolder: id.endsWith('/'), extension: '',
        });

        it('drops the item and anything under it, keeping the rest', () => {
            const service = new ExplorerClipboardService();
            service.set(sd, [at('a/old/'), at('a/old/x.txt'), at('a/older/'), at('b.txt')], 'copy');

            service.forget(sd, 'a/old/');

            expect(service.contents!.items.map(i => i.id)).toEqual(['a/older/', 'b.txt']);
            expect(service.contents!.action).toBe('copy');
        });

        it('empties the clipboard when nothing is left', () => {
            const service = new ExplorerClipboardService();
            service.set(sd, [at('a/old.txt')], 'move');

            service.forget(sd, 'a/old.txt');

            expect(service.contents).toBeNull();
        });

        it('leaves another storage alone', () => {
            const service = new ExplorerClipboardService();
            service.set({ connectionId: 'other', rootId: 'b' }, [at('a/old.txt')], 'copy');

            service.forget(sd, 'a/old.txt');

            expect(service.contents!.items.length).toBe(1);
        });
    });
});
