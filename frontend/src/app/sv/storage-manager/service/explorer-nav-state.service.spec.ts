import { ExplorerNavStateService } from './explorer-nav-state.service';
import { ExplorerItem } from '../common/explorer-item';

describe('ExplorerNavStateService', () => {
    let svc: ExplorerNavStateService;
    beforeEach(() => { svc = new ExplorerNavStateService(); });

    it('starts at an empty prefix, no descriptor', () => {
        expect(svc.prefix).toBe('');
        expect(svc.storageDescriptor).toBeNull();
        expect(svc.selection).toEqual([]);
    });

    it('setPrefix updates prefix and clears selection', () => {
        svc.setSelection([{ id: 'a', parentId: '', displayPath: 'a', name: 'a', isFolder: false, extension: '' } as ExplorerItem]);
        svc.setPrefix('recordings');
        expect(svc.prefix).toBe('recordings');
        expect(svc.selection).toEqual([]);
    });

    it('resets prefix and selection when the bucket changes', () => {
        svc.setStorageDescriptor({ connectionId: 'c1', rootId: 'b1' });
        svc.setPrefix('recordings');
        svc.setStorageDescriptor({ connectionId: 'c1', rootId: 'b2' });
        expect(svc.prefix).toBe('');
    });

    it('does NOT reset prefix when the same descriptor is set again', () => {
        svc.setStorageDescriptor({ connectionId: 'c1', rootId: 'b1' });
        svc.setPrefix('recordings');
        svc.setStorageDescriptor({ connectionId: 'c1', rootId: 'b1' });
        expect(svc.prefix).toBe('recordings');
    });

    it('emits prefix changes to subscribers', () => {
        const seen: string[] = [];
        svc.prefix$.subscribe(p => seen.push(p));
        svc.setPrefix('a');
        svc.setPrefix('a/b');
        expect(seen).toEqual(['', 'a', 'a/b']);
    });
});
