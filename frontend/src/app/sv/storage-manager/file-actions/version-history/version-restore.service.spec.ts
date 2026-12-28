import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { FakeHistory } from '../../connectors/testing/fake-history';
import { ExplorerChange } from '../../common/explorer-change';
import { ExplorerItem } from '../../common/explorer-item';
import { currentOf } from '../../service/dto/object-version';
import { WriteConflict } from '../../service/dto/stored-file';
import { VersionHistoryChanges } from './version-history-changes.service';
import { VersionRestoreService } from './version-restore.service';

describe('VersionRestoreService', () => {
    const scope = { connectionId: 'c1', rootId: 'bucket' };
    const item: ExplorerItem = { id: 'docs/notes.txt', parentId: 'docs/', name: 'notes.txt', displayPath: 'docs/notes.txt',
        isFolder: false, extension: 'txt' };
    let history: FakeHistory;
    let restorer: VersionRestoreService;
    let changes: ExplorerChange[];

    beforeEach(() => {
        history = new FakeHistory(item.id);
        ['one', 'two', 'three'].forEach(text => history.save(text));
        const connector = history.connector();
        TestBed.configureTestingModule({ providers: [{ provide: ConnectorRegistry, useValue: { for: () => connector } }] });
        restorer = TestBed.inject(VersionRestoreService);
        changes = [];
        TestBed.inject(VersionHistoryChanges).changes$.subscribe(change => changes.push(change));
    });

    it('restores an old version on top, and Undo puts the replaced one back, keeping every version', async () => {
        const first = history.versions[2];

        const restored = await firstValueFrom(restorer.restore(scope, item, first, currentOf(history.versions)));

        expect(history.current).toBe('one');
        expect(history.versions).toHaveLength(4);
        expect(restored.replacedVersionId).toBe('v3');

        await firstValueFrom(restorer.undo(scope, item, restored));

        expect(history.current).toBe('three');
        expect(history.versions).toHaveLength(5);
        // Each tells the file's folder to list again.
        expect(changes).toEqual([
            { storage: { connectionId: 'c1', rootId: 'bucket', rootPrefix: undefined }, parentId: 'docs/', entryIsFolder: false },
            { storage: { connectionId: 'c1', rootId: 'bucket', rootPrefix: undefined }, parentId: 'docs/', entryIsFolder: false },
        ]);
    });

    it('refuses a restore when someone saved since the history was read, and writes nothing', async () => {
        const seen = currentOf(history.versions);
        history.save('someone else\'s');

        await expect(firstValueFrom(restorer.restore(scope, item, history.versions[3], seen))).rejects.toBeInstanceOf(WriteConflict);
        expect(history.versions).toHaveLength(4);
        expect(changes).toEqual([]);
    });

    it('restores a deleted file pinned to its delete marker', async () => {
        history.delete();
        const latest = history.versions[0];

        const restored = await firstValueFrom(restorer.restore(scope, item, history.versions[1], latest));

        expect(history.current).toBe('three');
        expect(restored.replacedVersionId).toBeUndefined();
    });

    // Made again since the dialog read the history: the restore must not overwrite the new file.
    it('refuses to restore a deleted file someone has made again since', async () => {
        history.delete();
        const seen = history.versions[0];
        history.save('made again');

        await expect(firstValueFrom(restorer.restore(scope, item, history.versions[2], seen))).rejects.toBeInstanceOf(WriteConflict);
        expect(history.current).toBe('made again');
    });

    it('refuses to undo a restore that replaced nothing', async () => {
        await expect(firstValueFrom(restorer.undo(scope, item, { key: item.id, restoredFromVersionId: 'v1' })))
            .rejects.toThrow('cannot be undone');
    });
});
