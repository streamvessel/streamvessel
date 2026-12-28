import { ExplorerChange, FoldersLeft } from '../common/explorer-change';
import { ExplorerPane } from '../service/explorer-panes.service';
import { AssistantChanges } from './assistant-changes.service';

describe('AssistantChanges', () => {
    const scoped: ExplorerPane = { id: 'p-1', storageDescriptor: { connectionId: 'c-1', rootId: 'media', rootPrefix: 'team/' } as ExplorerPane['storageDescriptor'] };
    const other: ExplorerPane = { id: 'p-2', storageDescriptor: { connectionId: 'c-2', rootId: 'media' } as ExplorerPane['storageDescriptor'] };

    function record(service: AssistantChanges): { changes: ExplorerChange[]; left: FoldersLeft[] } {
        const seen = { changes: [] as ExplorerChange[], left: [] as FoldersLeft[] };
        service.changes$.subscribe(change => seen.changes.push(change));
        service.foldersLeft$.subscribe(left => seen.left.push(left));
        return seen;
    }

    it('stamps a change with the pane\'s own storage, scope root included, and lists the folder again', () => {
        const service = new AssistantChanges();
        const seen = record(service);
        service.wrote([{ connectionId: 'c-1', bucket: 'media', key: 'team/a/b.txt' }], [scoped, scoped, other]);
        expect(seen.changes).toEqual([
            { storage: { connectionId: 'c-1', rootId: 'media', rootPrefix: 'team/' }, parentId: 'team/a/', entryIsFolder: false },
        ]);
        expect(seen.left).toEqual([]);
    });

    it('reports a deleted folder as left, so a pane inside it moves out', () => {
        const service = new AssistantChanges();
        const seen = record(service);
        service.wrote([{ connectionId: 'c-1', bucket: 'media', key: 'team/old/', removed: true }], [scoped]);
        expect(seen.changes.map(change => change.parentId)).toEqual(['team/']);
        expect(seen.left).toEqual([{ storage: { connectionId: 'c-1', rootId: 'media', rootPrefix: 'team/' }, folderIds: ['team/old/'] }]);
    });

    it('lists both the folder written into and the one that holds it', () => {
        const service = new AssistantChanges();
        const seen = record(service);
        service.wrote([{ connectionId: 'c-1', bucket: 'media', key: 'team/copy/' }], [scoped]);
        expect(seen.changes.map(change => change.parentId)).toEqual(['team/', 'team/copy/']);
    });
});
