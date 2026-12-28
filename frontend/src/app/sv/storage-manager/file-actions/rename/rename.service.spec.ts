import type { Mock, MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { PageFlush } from '../../common/page-flush';
import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import { UndoService } from '../undo/undo.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { RenameResult, RenameService } from './rename.service';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { ExplorerClipboardService } from '../clipboard/explorer-clipboard.service';
import { ExplorerPane, ExplorerPanesService } from '../../service/explorer-panes.service';
import { S3StateService } from '../../service/s3-state.service';
import { BucketSearchService } from '../../search/bucket-search.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ConnectionScope, storageRef } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { ExplorerChange } from '../../common/explorer-change';
import { NameTakenError } from '../../service/dto/name-taken';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ActionOverlayService } from '../action-overlay.service';
import { RenameDialogComponent } from './rename-dialog.component';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('RenameService', () => {
    const s3: ConnectionScope = { connectionId: 'c', rootId: 'b' };
    const webdav: ConnectionScope = { connectionId: 'w', rootId: 'dav.example.com', connector: 'webdav' };
    const file: ExplorerItem = { id: 'a/old.txt', parentId: 'a/', displayPath: 'a/old.txt',
        name: 'old.txt', isFolder: false, extension: 'txt' };
    const folder: ExplorerItem = { id: 'a/old/', parentId: 'a/', displayPath: 'a/old/',
        name: 'old', isFolder: true, extension: '' };
    const row = (name: string, isFolder: boolean): ExplorerItem => ({
        id: `a/${name}${isFolder ? '/' : ''}`, parentId: 'a/', displayPath: '', name, isFolder, extension: '',
    });

    let connector: MockedObject<Connector>;
    let copyMove: MockedObject<FileCopyMoveService>;
    let clipboard: ExplorerClipboardService;
    let dialog: MockedObject<DialogService>;
    let overlay: MockedObject<ActionOverlayService>;
    let panes: {
        panes: ExplorerPane[];
        setPrefix: Mock;
    };
    let state: MockedObject<S3StateService>;
    let bucketSearch: MockedObject<BucketSearchService>;
    let analytics: MockedObject<AnalyticsService>;
    let undo: MockedObject<UndoService>;
    let messages: MockedObject<AppMessagesService>;
    let service: RenameService;
    let deletions: FolderDeletions;

    function build(serverRenames: boolean): void {
        connector = serverRenames ? fakeConnector() : fakeConnector({ rename: undefined });
        copyMove = spyObj<FileCopyMoveService>('FileCopyMoveService', ['copyMove']);
        copyMove.copyMove.mockResolvedValue(true);
        clipboard = new ExplorerClipboardService();
        panes = { panes: [], setPrefix: vi.fn() };
        state = spyObj<S3StateService>('S3StateService', ['repointFolder']);
        bucketSearch = spyObj<BucketSearchService>('BucketSearchService', ['invalidate']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackRename']);
        dialog = spyObj<DialogService>('DialogService', ['open']);
        overlay = spyObj<ActionOverlayService>('ActionOverlayService', ['markOpen', 'markClosed']);
        undo = spyObj<UndoService>('UndoService', ['offer', 'flush']);
        undo.flush.mockReturnValue(null);
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showError', 'showInfo']);
        deletions = new FolderDeletions();
        service = new RenameService(fakeRegistry(connector), copyMove, clipboard, panes as unknown as ExplorerPanesService, state, bucketSearch, analytics, dialog, overlay, undo, messages, deletions, new PageFlush(new NgZone({ enableLongStackTrace: false }), 0), RenameDialogComponent);
    }

    describe('on S3', () => {
        beforeEach(() => { build(false); });

        it('moves the item to its new name in its own folder', async () => {
            const result = firstValueFrom(service.result$);

            await service.rename(s3, file, 'new.txt');

            expect(connector.listItems).toHaveBeenCalledWith(s3, 'a/');
            const descriptor = vi.mocked(copyMove.copyMove).mock.lastCall[0];
            expect(descriptor).toEqual(expect.objectContaining({
                sourceStorageDescriptor: s3,
                destinationStorageDescriptor: s3,
                copyMoveItemsHandle: { sourceItem: file, action: 'move' },
                destinationPrefix: 'a/',
                targetName: 'new.txt',
                rename: true,
            }));
            expect(await result).toEqual({ storage: storageRef(s3), item: file, newId: 'a/new.txt', complete: true });
            expect(connector.releaseBatch).toHaveBeenCalledWith(descriptor.batchId);
            expect(analytics.trackRename).toHaveBeenCalledTimes(1);
            expect(analytics.trackRename).toHaveBeenCalledWith(false, undefined);
        });

        it('renames nothing inside a folder whose delete is running', async () => {
            const folder: ExplorerItem = { id: 'a/', parentId: '', displayPath: 'a/', name: 'a', isFolder: true, extension: '' };
            deletions.start(storageRef(s3), folder);

            await service.rename(s3, file, 'new.txt');

            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(messages.showInfo).toHaveBeenCalledTimes(1);
            expect(messages.showInfo).toHaveBeenCalledWith('a is being deleted. Try again once it has finished.');
            deletions.end(storageRef(s3), folder);
        });

        it('refuses a name a file already has, and moves nothing', async () => {
            connector.listItems.mockReturnValue(of({ rows: [row('new.txt', false)] }));

            const rejected = service.rename(s3, file, 'new.txt');
            await expect(rejected).rejects.toBeInstanceOf(NameTakenError);
            await expect(rejected).rejects.toHaveProperty('message', 'A file or folder named new.txt already exists here');
            expect(copyMove.copyMove).not.toHaveBeenCalled();
        });

        it('refuses a name a folder already has', async () => {
            connector.listItems.mockReturnValue(of({ rows: [row('new', true)] }));

            await expect(service.rename(s3, file, 'new')).rejects.toThrowError(NameTakenError);
            expect(copyMove.copyMove).not.toHaveBeenCalled();
        });

        it('goes ahead when only other names are taken', async () => {
            connector.listItems.mockReturnValue(of({ rows: [row('other.txt', false), row('old.txt', false)] }));

            await service.rename(s3, file, 'new.txt');

            expect(copyMove.copyMove).toHaveBeenCalled();
        });

        it('re-points what still names a fully moved folder', async () => {
            panes.panes = [
                { id: 'p1', storageDescriptor: s3, prefix: 'a/old/sub/' },
                { id: 'p2', storageDescriptor: s3, prefix: 'a/older/' },
                { id: 'p3', storageDescriptor: { connectionId: 'other', rootId: 'b' }, prefix: 'a/old/' },
            ];
            clipboard.set(s3, [{ ...file, id: 'a/old/x.txt', parentId: 'a/old/' }, row('keep.txt', false)], 'copy');
            const result = firstValueFrom(service.result$);

            await service.rename(s3, folder, 'new');
            await result;

            expect(vi.mocked(panes.setPrefix).mock.calls).toEqual([['p1', 'a/new/sub/']]);
            expect(state.repointFolder).toHaveBeenCalledWith(s3, 'a/old/', 'a/new/');
            expect(clipboard.contents!.items.map(i => i.id)).toEqual(['a/keep.txt']);
            expect(analytics.trackRename).toHaveBeenCalledTimes(1);
            expect(analytics.trackRename).toHaveBeenCalledWith(true, undefined);
        });

        it('touches nothing that still names the old folder after a partial move', async () => {
            copyMove.copyMove.mockResolvedValue(false);
            panes.panes = [{ id: 'p1', storageDescriptor: s3, prefix: 'a/old/' }];
            clipboard.set(s3, [folder], 'copy');
            const result = firstValueFrom(service.result$);

            await service.rename(s3, folder, 'new');

            expect(await result).toEqual({ storage: storageRef(s3), item: folder, newId: 'a/new/', complete: false });
            expect(panes.setPrefix).not.toHaveBeenCalled();
            expect(state.repointFolder).not.toHaveBeenCalled();
            expect(clipboard.contents!.items).toEqual([folder]);
            expect(analytics.trackRename).not.toHaveBeenCalled();
        });

        it('settles once the move has started, before it ends', async () => {
            copyMove.copyMove.mockReturnValue(new Promise<boolean>(() => undefined));
            const results: RenameResult[] = [];
            service.result$.subscribe(r => results.push(r));

            await service.rename(s3, file, 'new.txt');
            await new Promise(resolve => setTimeout(resolve));

            expect(copyMove.copyMove).toHaveBeenCalled();
            expect(results).toEqual([]);
        });

        it('still reports the result once when a clean-up step throws', async () => {
            vi.spyOn(clipboard, 'forget').mockImplementation(() => {
                throw new Error('boom');
            });
            const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const results: RenameResult[] = [];
            service.result$.subscribe(r => results.push(r));

            await service.rename(s3, file, 'new.txt');
            await new Promise(resolve => setTimeout(resolve));

            expect(results).toEqual([{ storage: storageRef(s3), item: file, newId: 'a/new.txt', complete: true }]);
            expect(logged).toHaveBeenCalled();
        });
    });

    describe('on storage that ignores case', () => {
        beforeEach(() => {
            build(false);
            connector.capabilities.mockReturnValue({ ...connector.capabilities(), caseInsensitiveNames: true });
        });

        it('refuses a name another file has in another case', async () => {
            connector.listItems.mockReturnValue(of({ rows: [file, row('New.txt', false)] }));

            await expect(service.rename(s3, file, 'new.txt')).rejects.toBeInstanceOf(NameTakenError);
            expect(copyMove.copyMove).not.toHaveBeenCalled();
        });

        it('lets a rename change only the case of the name', async () => {
            connector.listItems.mockReturnValue(of({ rows: [file] }));

            await service.rename(s3, file, 'OLD.txt');

            expect(copyMove.copyMove).toHaveBeenCalled();
        });
    });

    describe('on WebDAV', () => {
        beforeEach(() => { build(true); });

        it('asks the server to rename, and reports the old row gone and the new one added', async () => {
            connector.rename!.mockReturnValue(of(null));
            const changes: ExplorerChange[] = [];
            service.changes$.subscribe(c => changes.push(c));
            const result = firstValueFrom(service.result$);

            await service.rename(webdav, file, 'new.txt');

            expect(connector.rename).toHaveBeenCalledWith(webdav, 'a/old.txt', 'new.txt');
            expect(connector.listItems).not.toHaveBeenCalled();
            expect(copyMove.copyMove).not.toHaveBeenCalled();
            expect(changes).toEqual([
                { storage: storageRef(webdav), parentId: 'a/', entryIsFolder: false,
                    entry: { row: file, gone: true } },
                { storage: storageRef(webdav), parentId: 'a/', entryIsFolder: false,
                    entry: { row: expect.objectContaining({ id: 'a/new.txt', name: 'new.txt', extension: 'txt' }) } },
            ]);
            expect(bucketSearch.invalidate).toHaveBeenCalledWith('w', 'dav.example.com');
            expect(await result).toEqual({ storage: storageRef(webdav), item: file, newId: 'a/new.txt', complete: true });
        });

        it('reports the rename with its connector', async () => {
            connector.rename!.mockReturnValue(of(null));

            await service.rename(webdav, file, 'new.txt');

            expect(analytics.trackRename).toHaveBeenCalledTimes(1);

            expect(analytics.trackRename).toHaveBeenCalledWith(false, 'webdav');
        });

        it('passes a taken name back and changes nothing', async () => {
            connector.rename!.mockReturnValue(throwError(() => new NameTakenError('new.txt')));
            const changes: ExplorerChange[] = [];
            service.changes$.subscribe(c => changes.push(c));

            await expect(service.rename(webdav, file, 'new.txt')).rejects.toThrowError(NameTakenError);
            expect(changes).toEqual([]);
            expect(bucketSearch.invalidate).not.toHaveBeenCalled();
        });

        it('still succeeds once the server renamed, when a clean-up step throws', async () => {
            connector.rename!.mockReturnValue(of(null));
            vi.spyOn(clipboard, 'forget').mockImplementation(() => {
                throw new Error('boom');
            });
            const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const results: RenameResult[] = [];
            service.result$.subscribe(r => results.push(r));

            await expect(service.rename(webdav, file, 'new.txt')).resolves.not.toThrow();

            expect(results).toEqual([{ storage: storageRef(webdav), item: file, newId: 'a/new.txt', complete: true }]);
            expect(logged).toHaveBeenCalled();
        });
    });

    describe('the dialog', () => {
        beforeEach(() => { build(false); });

        it('opens modal, and counts as an open overlay until it closes', () => {
            const closed = new Subject<void>();
            dialog.open.mockReturnValue({ onClose: closed } as unknown as DynamicDialogRef);

            service.openDialog({ storageDescriptor: s3, item: folder });

            expect(dialog.open).toHaveBeenCalledWith(RenameDialogComponent, expect.objectContaining({
                header: 'Rename folder', modal: true, data: { storageDescriptor: s3, item: folder },
            }));
            expect(overlay.markOpen).toHaveBeenCalled();
            closed.next();
            expect(overlay.markClosed).toHaveBeenCalled();
        });

        it('counts one close however often the dialog reports closing', () => {
            const closed = new Subject<void>();
            dialog.open.mockReturnValue({ onClose: closed } as unknown as DynamicDialogRef);

            service.openDialog({ storageDescriptor: s3, item: file });
            closed.next();
            closed.next();

            expect(overlay.markClosed).toHaveBeenCalledTimes(1);
        });

        it('leaves Escape to the dialog, which ignores it while a rename is in flight', () => {
            dialog.open.mockReturnValue(null);

            service.openDialog({ storageDescriptor: s3, item: file });

            expect(vi.mocked(dialog.open).mock.lastCall[1].closeOnEscape).toBe(false);
        });

        it('counts nothing open when PrimeNG refuses a second rename dialog', () => {
            dialog.open.mockReturnValue(null);

            service.openDialog({ storageDescriptor: s3, item: folder });

            expect(overlay.markOpen).not.toHaveBeenCalled();
        });
    });

    describe('undo', () => {
        it('offers to put the old name back once a server rename is done, and does it by renaming back', async () => {
            build(true);
            connector.rename.mockReturnValue(of({}));

            await service.rename(webdav, file, 'new.txt');

            expect(undo.offer).toHaveBeenCalledTimes(1);
            const offer = vi.mocked(undo.offer).mock.lastCall[0];
            expect(offer.message).toBe('Renamed to new.txt');
            offer.undo();
            await new Promise(resolve => setTimeout(resolve));
            expect(connector.rename).toHaveBeenCalledWith(webdav, 'a/new.txt', 'old.txt');
            await Promise.resolve();
            // The rename back offers no undo of its own.
            expect(undo.offer).toHaveBeenCalledTimes(1);
        });

        it('offers nothing for an S3 rename that did not complete', async () => {
            build(false);
            copyMove.copyMove.mockResolvedValue(false);

            await service.rename(s3, file, 'new.txt');
            await new Promise(resolve => setTimeout(resolve));

            expect(undo.offer).not.toHaveBeenCalled();
        });
    });
});
