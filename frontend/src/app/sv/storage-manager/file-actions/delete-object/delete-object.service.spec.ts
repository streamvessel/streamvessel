import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { BucketVersioningFacts } from '../../service/dto/object-version';
import type { Mock, MockedObject } from 'vitest';
import { userFacing } from '../../../../service/user-facing-error';
import { TestBed } from '@angular/core/testing';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, EMPTY, Observable, of, Subject, throwError } from 'rxjs';
import { DeleteConfirmService } from './delete-confirm.service';
import { FileCopyMoveService } from '../file-copy-move/file-copy-move.service';
import { DELETE_DELAY_MS, UndoOffer, UndoService } from '../undo/undo.service';
import { DeleteObjectService } from './delete-object.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { FAKE_CAPABILITIES, fakeConnector } from '../../connectors/testing/fake-connector';
import { AnalyticsService } from '../../../../service/analytics.service';
import { PartialDeleteError } from '../../service/dto/partial-delete-error';
import { DeletedObjects, DeleteDeclinedError, DeleteStoppedError, DeleteSummary, StopSignal } from '../../service/dto/delete-summary';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { BucketSearchService } from '../../search/bucket-search.service';
import { ConnectionScope } from '../../common/connection-scope';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ExplorerChange, FoldersLeft } from '../../common/explorer-change';
import { FolderDeletions } from './folder-deletions.service';
import { FolderDeleteFollow, FolderDeleteState } from './folder-delete-dialog.component';
import { DeletionProgress } from '../file-copy-move/transfer-progress/TransferProgressData';
import { spyObj } from '../../../../../testing/spy-obj';

describe('DeleteObjectService', () => {
    let service: DeleteObjectService;
    let s3Service: MockedObject<Connector>;
    let messageService: MockedObject<MessageService>;
    let analyticsService: MockedObject<AnalyticsService>;
    let bucketSearch: MockedObject<BucketSearchService>;
    let confirm: MockedObject<DeleteConfirmService>;
    let undo: MockedObject<UndoService>;
    let transfers: MockedObject<FileCopyMoveService>;
    let deletions: FolderDeletions;
    let settleDeletion: Mock;
    let deletedPage: Mock;
    let changes: ExplorerChange[];
    let dialog: BehaviorSubject<FolderDeleteState> | null;
    let stopFromDialog: () => void;
    let dialogClosed: Subject<boolean>;

    const storageDescriptor = { connectionId: 'c1', rootId: 'mybucket' };
    const bucket = { connectionId: 'c1', rootId: 'mybucket' };
    const folder: ExplorerItem = { id: 'team/', parentId: parentOf('team/'), displayPath: 'team/', name: 'team', isFolder: true, extension: '' };
    const file: ExplorerItem = { id: 'notes.txt', parentId: '', displayPath: 'notes.txt', name: 'notes.txt', isFolder: false, extension: 'txt' };
    const partialFailure = new PartialDeleteError(2, [{ key: 'team/locked.pdf', code: 'AccessDenied' }]);

    const lastToast = () => vi.mocked(messageService.add).mock.lastCall[0];
    const settled = () => new Promise(resolve => setTimeout(resolve));

    /** A folder delete the test drives page by page. */
    function pagedDelete(): {
        page: (keys: string[]) => void;
        finish: () => void;
        fail: (error: unknown) => void;
        stop: () => StopSignal | undefined;
    } {
        const done = new Subject<DeleteSummary>();
        let report: DeletedObjects | undefined;
        let signal: StopSignal | undefined;
        let total = 0;
        s3Service.deletePrefix.mockImplementation((_scope: ConnectionScope, _id: string, onDeleted?: DeletedObjects, stop?: StopSignal) => {
            report = onDeleted;
            signal = stop;
            return done as Observable<unknown>;
        });
        return {
            page: keys => { total += keys.length; report?.({ count: keys.length, keys }); },
            finish: () => { done.next({ deleted: total, errors: [] }); done.complete(); },
            fail: error => done.error(error),
            stop: () => signal,
        };
    }

    beforeEach(() => {
        s3Service = fakeConnector();
        messageService = spyObj<MessageService>('MessageService', ['add']);
        analyticsService = spyObj<AnalyticsService>('AnalyticsService', ['trackFileDelete']);
        bucketSearch = spyObj<BucketSearchService>('BucketSearchService', ['invalidate']);
        confirm = spyObj<DeleteConfirmService>('DeleteConfirmService', ['ask', 'follow']);
        confirm.ask.mockReturnValue(of(true));
        dialog = null;
        dialogClosed = new Subject<boolean>();
        confirm.follow.mockImplementation((data: FolderDeleteFollow) => {
            dialog = data.state$ as BehaviorSubject<FolderDeleteState>;
            stopFromDialog = data.stop;
            return dialogClosed;
        });
        settleDeletion = vi.fn();
        deletedPage = vi.fn();
        transfers = spyObj<FileCopyMoveService>('FileCopyMoveService', ['trackDeletion', 'showDeletions', 'forgetDeletions', 'stopping']);
        transfers.trackDeletion.mockImplementation((name: string) => ({ row: new DeletionProgress(name), deleted: deletedPage, settle: settleDeletion }));
        // The undo window ends at once; the cases about the window itself hold the offer instead.
        undo = spyObj<UndoService>('UndoService', ['offer', 'flush']);
        undo.flush.mockReturnValue(null);
        undo.offer.mockImplementation((offer: UndoOffer) => { void offer.commit?.(); });

        TestBed.configureTestingModule({
            providers: [
                DeleteObjectService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(s3Service) },
                { provide: MessageService, useValue: messageService },
                { provide: DeleteConfirmService, useValue: confirm },
                { provide: UndoService, useValue: undo },
                { provide: FileCopyMoveService, useValue: transfers },
                { provide: AnalyticsService, useValue: analyticsService },
                { provide: BucketSearchService, useValue: bucketSearch },
            ],
        });
        service = TestBed.inject(DeleteObjectService);
        deletions = TestBed.inject(FolderDeletions);
        s3Service.delete.mockReturnValue(of({}));
        s3Service.deletePrefix.mockReturnValue(of({ deleted: 1, errors: [] }));
        changes = [];
        service.changes$.subscribe(change => changes.push(change));
    });

    // An unguarded selection reached processDeleteObjectEvent empty.
    it('does nothing when items is empty', () => {
        expect(() => service.delete({ storageDescriptor, items: [] })).not.toThrow();

        expect(confirm.ask).not.toHaveBeenCalled();
    });

    describe('a file', () => {
        let held: UndoOffer;

        beforeEach(() => { undo.offer.mockImplementation((offer: UndoOffer) => held = offer); });

        it('leaves at once without asking, and sends nothing until the undo window ends', () => {
            service.delete({ storageDescriptor, items: [file] });

            expect(confirm.ask).not.toHaveBeenCalled();
            expect(changes).toEqual([expect.objectContaining({ entry: { row: file, gone: true }, staged: true })]);
            expect(held.message).toBe('Deleted notes.txt');
            expect(held.lifeMs).toBe(DELETE_DELAY_MS);
            expect(s3Service.delete).not.toHaveBeenCalled();
        });

        it('comes back on Undo, and is never sent', () => {
            service.delete({ storageDescriptor, items: [file] });

            held.undo();

            expect(changes[1]).toEqual(expect.objectContaining({ entry: { row: file }, staged: true }));
            expect(s3Service.delete).not.toHaveBeenCalled();
        });

        it('is sent when the window ends, stamped with the storage it came from', async () => {
            const scoped = { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' };
            service.delete({ storageDescriptor: scoped, items: [file] });

            await held.commit!();

            expect(s3Service.delete).toHaveBeenCalledTimes(1);

            expect(s3Service.delete).toHaveBeenCalledWith(scoped, file.id);
            expect(changes.map(change => change.storage)).toEqual([scoped, scoped]);
            expect(changes[changes.length - 1].staged).toBeUndefined();
            expect(bucketSearch.invalidate).toHaveBeenCalledWith('c1', 'b1');
            expect(analyticsService.trackFileDelete).toHaveBeenCalledTimes(1);
        });

        it('comes back, and says so, when the delete fails', async () => {
            s3Service.delete.mockReturnValue(throwError(() => new Error('denied')));
            service.delete({ storageDescriptor, items: [file] });

            await held.commit!();

            expect(changes[changes.length - 1]).toEqual(expect.objectContaining({ entry: { row: file } }));
            expect(lastToast().summary).toBe('Removal request failed.');
        });

        it('says why, where the storage worded the failure for people', async () => {
            s3Service.delete.mockReturnValue(throwError(() => userFacing(new Error('Too big for the Recycle Bin, or this drive has none.'))));
            service.delete({ storageDescriptor, items: [file] });

            await held.commit!();

            expect(lastToast().summary).toBe('Too big for the Recycle Bin, or this drive has none.');
        });

        it('is published once as it leaves and once as it goes, on changes$ alone', async () => {
            service.delete({ storageDescriptor, items: [file] });
            await held.commit!();

            expect(changes.map(change => [change.entry, change.staged, change.deleted])).toEqual([
                [{ row: file, gone: true }, true, undefined],
                [{ row: file, gone: true }, undefined, true],
            ]);
        });

        it('asks first when several are selected, then gives them the same window', () => {
            const other = { ...file, id: 'b.txt', name: 'b.txt', displayPath: 'b.txt' };

            service.delete({ storageDescriptor, items: [file, other] });

            expect(confirm.ask).toHaveBeenCalledTimes(1);

            expect(confirm.ask).toHaveBeenCalledWith({ storageDescriptor, items: [file, other] });
            expect(held.message).toBe('Deleted 2 items');
        });
    });

    describe('a folder', () => {
        it('asks, then starts at once with no Undo, under a dialog that shows its progress', () => {
            const pages = pagedDelete();

            service.delete({ storageDescriptor, items: [folder] });

            expect(confirm.ask).toHaveBeenCalledTimes(1);
            expect(undo.offer).not.toHaveBeenCalled();
            expect(s3Service.deletePrefix).toHaveBeenCalled();
            expect(dialog!.value).toEqual(expect.objectContaining({ title: 'Deleting team', stoppable: true, stopping: false }));
            expect(dialog!.value.rows.map(row => row.name)).toEqual(['team']);
            pages.finish();
        });

        it('opens the transfer panel only when sent to the background', () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });

            expect(transfers.showDeletions).not.toHaveBeenCalled();
            dialogClosed.next(true);
            expect(transfers.showDeletions).toHaveBeenCalledTimes(1);
            pages.finish();
        });

        it('leaves the panel shut when the dialog is closed at the end', async () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });
            pages.finish();
            await settled();

            dialogClosed.next(false);
            expect(transfers.showDeletions).not.toHaveBeenCalled();
        });

        it('stops after the page in flight on Stop, keeps the folder, and says how far it got', async () => {
            const left: FoldersLeft[] = [];
            service.foldersLeft$.subscribe(event => left.push(event));
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });
            pages.page(['team/a.txt']);

            stopFromDialog();
            expect(pages.stop()!.requested).toBe(true);
            expect(dialog!.value.stopping).toBe(true);
            pages.fail(new DeleteStoppedError());
            await settled();

            expect(changes.some(change => change.entry?.row.id === folder.id)).toBe(false);
            expect(left[0].folderIds).toContain('team/');
            expect(dialog!.value.outcome).toEqual({
                ok: true, title: 'Stopped deleting team', detail: '1 object deleted before it stopped. The rest is still there.',
            });
            expect(messageService.add).not.toHaveBeenCalled();
        });

        it('says it stopped, and what was refused, when a refusal came before Stop', async () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });
            pages.page(['team/a.txt']);

            stopFromDialog();
            expect(transfers.stopping).toHaveBeenCalledTimes(1);
            expect(transfers.stopping).toHaveBeenCalledWith(dialog!.value.rows);
            pages.fail(new PartialDeleteError(1, [{ key: 'team/b.txt', code: 'AccessDenied' }], true));
            await settled();

            expect(dialog!.value.outcome).toEqual({
                ok: false, title: 'Stopped deleting team',
                detail: 'team/b.txt could not be deleted (AccessDenied). 1 object deleted; the rest is still there.',
            });
        });

        it('claims no stop when Stop came only as the last page landed', async () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });

            stopFromDialog();
            pages.fail(new PartialDeleteError(1, [{ key: 'team/b.txt', code: 'AccessDenied' }]));
            await settled();

            expect(dialog!.value.outcome?.title).toBe('Could not delete team');
        });

        it('unlocks the folder, and says why, when the send itself throws', async () => {
            s3Service.deletePrefix.mockImplementation(() => { throw new Error('connector gone'); });

            service.delete({ storageDescriptor, items: [folder] });
            await settled();

            expect(deletions.blocking(bucket, 'team/')).toBeNull();
            expect(dialog!.value.outcome?.ok).toBe(false);
        });

        it('stops from the panel too, and raises no toast for it in the background', async () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });
            dialogClosed.next(true);

            const stopFromPanel = vi.mocked(transfers.trackDeletion).mock.lastCall[1]!;
            stopFromPanel();
            expect(pages.stop()!.requested).toBe(true);
            pages.fail(new DeleteStoppedError());
            await settled();

            expect(messageService.add).not.toHaveBeenCalled();
        });

        it('offers no Stop where the storage deletes a folder in one request', () => {
            s3Service.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, stopFolderDelete: false });
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });

            expect(dialog!.value.stoppable).toBe(false);
            expect(vi.mocked(transfers.trackDeletion).mock.lastCall[1]).toBeUndefined();
            pages.finish();
        });

        it('takes each deleted object off screen as its page lands, and the folder once all went', async () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });

            pages.page(['team/a.txt', 'team/sub/', 'team/sub/b.txt']);

            expect(changes.map(change => change.entry?.row.id)).toEqual(['team/a.txt', 'team/sub/b.txt']);
            expect(changes.every(change => change.deleted && change.entry?.gone)).toBe(true);
            expect(bucketSearch.invalidate).toHaveBeenCalledWith('c1', 'mybucket');
            pages.finish();
            await settled();
            expect(changes[changes.length - 1]).toEqual(expect.objectContaining({ entry: { row: folder, gone: true }, deleted: true }));
            expect(dialog!.value.outcome).toEqual({ ok: true, title: 'Deleted team', detail: '3 objects deleted.' });
            expect(messageService.add).not.toHaveBeenCalled();
        });

        it('stays, with what is left, when its delete stops partway, and the dialog says why', async () => {
            const left: FoldersLeft[] = [];
            service.foldersLeft$.subscribe(event => left.push(event));
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });

            pages.page(['team/a.txt', 'team/sub/b.txt']);
            pages.fail(partialFailure);
            await settled();

            expect(changes.some(change => change.entry?.row.id === folder.id)).toBe(false);
            // The folder, and every folder inside it its objects left, may have emptied away.
            expect([...left[0].folderIds].sort()).toEqual(['team/', 'team/sub/']);
            expect(dialog!.value.outcome).toEqual({ ok: false, title: 'Could not delete team', detail: partialFailure.message });
            expect(messageService.add).not.toHaveBeenCalled();
        });

        it('reports through a toast once the dialog was sent to the background', async () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });

            dialogClosed.next(true);
            pages.page(['team/a.txt']);
            pages.fail(partialFailure);
            await settled();

            expect(lastToast()).toEqual(expect.objectContaining({ severity: 'error', summary: partialFailure.message }));
        });

        it('forgets its panel rows once the dialog is closed at the end', async () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });
            pages.finish();
            await settled();

            dialogClosed.next(false);
            expect(transfers.forgetDeletions).toHaveBeenCalledTimes(1);
            expect(transfers.forgetDeletions).toHaveBeenCalledWith(dialog!.value.rows);
        });

        it('counts what a one-request storage reports at the end', async () => {
            s3Service.deletePrefix.mockReturnValue(of({ deleted: 4, errors: [] }));

            service.delete({ storageDescriptor, items: [folder] });
            await settled();

            expect(dialog!.value.outcome?.detail).toBe('4 objects deleted.');
        });

        it('claims no count where the storage gives none', async () => {
            s3Service.deletePrefix.mockReturnValue(of(null));

            service.delete({ storageDescriptor, items: [folder] });
            await settled();

            expect(dialog!.value.outcome?.detail).toBe('Everything in it is gone.');
        });

        it('counts the files deleted beside a folder', async () => {
            s3Service.deletePrefix.mockReturnValue(of({ deleted: 3, errors: [] }));

            service.delete({ storageDescriptor, items: [folder, file] });
            await settled();

            expect(dialog!.value.outcome?.detail).toBe('4 objects deleted.');
        });

        it('sends a file Undo is still holding before the folder delete starts', async () => {
            let release!: () => void;
            undo.flush.mockReturnValue(new Promise<void>(resolve => release = resolve));

            service.delete({ storageDescriptor, items: [folder] });
            expect(s3Service.deletePrefix).not.toHaveBeenCalled();
            release();
            await settled();

            expect(s3Service.deletePrefix).toHaveBeenCalled();
        });

        it('leaves even when the storage says nothing at the end', async () => {
            s3Service.deletePrefix.mockReturnValue(EMPTY);

            service.delete({ storageDescriptor, items: [folder] });
            await settled();

            expect(changes).toContainEqual(expect.objectContaining({ entry: { row: folder, gone: true } }));
        });

        it('shows in the transfer panel, with each page counted as it lands', () => {
            const pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });

            pages.page(['team/a.txt', 'team/b.txt']);
            pages.page(['team/c.txt']);
            pages.finish();

            expect(transfers.trackDeletion).toHaveBeenCalledTimes(1);

            expect(transfers.trackDeletion).toHaveBeenCalledWith('team', expect.any(Function));
            expect(vi.mocked(deletedPage).mock.calls).toEqual([[2], [1]]);
            expect(vi.mocked(settleDeletion).mock.calls[0]).toEqual([{ deleted: 3 }]);
        });

        it('marks the panel row failed when the delete fails', () => {
            s3Service.deletePrefix.mockReturnValue(throwError(() => partialFailure));

            service.delete({ storageDescriptor, items: [folder] });

            expect(vi.mocked(settleDeletion).mock.calls[0]).toEqual([{ error: partialFailure }]);
        });

        it('deletes nothing when the prompt is cancelled', () => {
            confirm.ask.mockReturnValue(of(false));

            service.delete({ storageDescriptor, items: [folder] });

            expect(s3Service.deletePrefix).not.toHaveBeenCalled();
            expect(confirm.follow).not.toHaveBeenCalled();
        });
    });

    describe('a folder whose delete is running', () => {
        let pages: ReturnType<typeof pagedDelete>;

        beforeEach(() => {
            pages = pagedDelete();
            service.delete({ storageDescriptor, items: [folder] });
            confirm.ask.mockClear();
        });

        afterEach(() => pages.finish());

        it('cannot be deleted again, nor anything inside it, until it ends', async () => {
            const inside = { ...file, id: 'team/a.txt', parentId: 'team/', name: 'a.txt' };

            service.delete({ storageDescriptor, items: [folder] });
            service.delete({ storageDescriptor, items: [inside] });

            expect(confirm.ask).not.toHaveBeenCalled();
            expect(undo.offer).not.toHaveBeenCalled();
            expect(lastToast()).toEqual(expect.objectContaining({ severity: 'info', summary: 'team is being deleted. Try again once it has finished.' }));

            pages.finish();
            await settled();
            service.delete({ storageDescriptor, items: [folder] });
            expect(confirm.ask).toHaveBeenCalledTimes(1);
        });

        it('blocks a folder above it too', () => {
            const nested = { ...folder, id: 'org/team/', parentId: 'org/', name: 'team' };
            const parent = { ...folder, id: 'org/', parentId: '', name: 'org' };
            deletions.start(bucket, nested);

            service.delete({ storageDescriptor, items: [parent] });

            expect(confirm.ask).not.toHaveBeenCalled();
            deletions.end(bucket, nested);
        });

        it('is left out of a selection, while the rest goes', () => {
            const other = { ...file, id: 'b.txt', name: 'b.txt', displayPath: 'b.txt' };

            service.delete({ storageDescriptor, items: [folder, file, other] });

            expect(confirm.ask).toHaveBeenCalledTimes(1);

            expect(confirm.ask).toHaveBeenCalledWith({ storageDescriptor, items: [file, other] });
            expect(lastToast().summary).toBe('team is being deleted. Try again once it has finished.');
        });

        it('is checked again once the prompt is answered', () => {
            const other = { ...folder, id: 'docs/', name: 'docs', displayPath: 'docs/' };
            const answer = new Subject<boolean>();
            confirm.ask.mockReturnValue(answer);
            service.delete({ storageDescriptor, items: [other] });
            confirm.ask.mockReturnValue(of(true));
            service.delete({ storageDescriptor, items: [other] });

            answer.next(true);

            expect(s3Service.deletePrefix).toHaveBeenCalledTimes(2);
            expect(lastToast().summary).toBe('docs is being deleted. Try again once it has finished.');
        });

        it('is out of reach for a write until the delete ends', async () => {
            expect(deletions.blocking(bucket, 'team/a.txt')).toEqual(folder);
            expect(deletions.holding(bucket, 'team/')).toEqual(folder);
            expect(deletions.holding(bucket, '')).toBeNull();
            expect(deletions.blocking({ connectionId: 'c1', rootId: 'other' }, 'team/a.txt')).toBeNull();
            expect(deletions.pathsIn(bucket).covers('team/a.txt')).toBe(true);

            pages.finish();
            await settled();

            expect(deletions.blocking(bucket, 'team/a.txt')).toBeNull();
        });
    });

    describe('a selection holding a folder and a file', () => {
        it('sends both at once: the file leaves once deleted, the folder as its objects go', async () => {
            service.delete({ storageDescriptor, items: [folder, file] });
            await settled();

            expect(undo.offer).not.toHaveBeenCalled();
            expect(s3Service.delete).toHaveBeenCalledTimes(1);
            expect(s3Service.delete).toHaveBeenCalledWith(storageDescriptor, file.id);
            expect(changes.every(change => !change.staged)).toBe(true);
            expect(dialog!.value.outcome?.title).toBe('Deleted 2 items');
        });

        it('says how many items failed', async () => {
            s3Service.deletePrefix.mockReturnValue(throwError(() => partialFailure));

            service.delete({ storageDescriptor, items: [folder, file] });
            await settled();

            expect(dialog!.value.outcome).toEqual(expect.objectContaining({
                ok: false, detail: `1 of 2 items could not be deleted. ${partialFailure.message}`,
            }));
            expect(analyticsService.trackFileDelete).toHaveBeenCalledTimes(1);
        });

        it('counts nothing when every item failed', async () => {
            s3Service.deletePrefix.mockReturnValue(throwError(() => partialFailure));
            s3Service.delete.mockReturnValue(throwError(() => new TypeError('Failed to fetch')));

            service.delete({ storageDescriptor, items: [folder, file] });
            await settled();

            expect(analyticsService.trackFileDelete).not.toHaveBeenCalled();
        });

        it('does not put a failed file back: it never left', async () => {
            s3Service.delete.mockReturnValue(throwError(() => new Error('denied')));

            service.delete({ storageDescriptor, items: [folder, file] });
            await settled();

            expect(changes.filter(change => change.entry && !change.entry.gone)).toEqual([]);
        });
    });

    describe('the folders a delete left', () => {
        let left: FoldersLeft[];

        beforeEach(() => {
            left = [];
            service.foldersLeft$.subscribe(event => left.push(event));
        });

        it('are published once, naming the folder each item left', async () => {
            const other: ExplorerItem = { ...file, id: 'docs/a.txt', parentId: 'docs/', displayPath: 'docs/a.txt', name: 'a.txt' };

            service.delete({ storageDescriptor, items: [folder, file, other] });
            await settled();

            expect(left.length).toBe(1);
            expect([...left[0].folderIds].sort()).toEqual(['', 'docs/']);
        });

        it('are not published where empty folders outlive their contents', async () => {
            s3Service.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, emptyFoldersVanish: false } as any);

            service.delete({ storageDescriptor, items: [folder] });
            await settled();

            expect(left).toEqual([]);
        });

        it('are not published when nothing went', async () => {
            s3Service.delete.mockReturnValue(throwError(() => new Error('denied')));

            service.delete({ storageDescriptor, items: [file] });
            await settled();

            expect(left).toEqual([]);
        });
    });

    describe('where the connector moves to a trash', () => {
        const zoom: ConnectionScope = { connectionId: 'z1', rootId: 'me', connector: 'zoom' };

        beforeEach(() => {
            s3Service.capabilities.mockReturnValue({ ...s3Service.capabilities(), trash: true, restore: true });
        });

        it('says the items move to that connector\'s trash', async () => {
            service.delete({ storageDescriptor: zoom, items: [folder, file] });

            expect(confirm.ask).toHaveBeenCalledTimes(1);

            expect(confirm.ask).toHaveBeenCalledWith({ storageDescriptor: zoom, items: [folder, file], trashName: 'the Zoom trash' });
            expect(dialog!.value.title).toBe('Moving 2 items to the Zoom trash');
            await settled();
            expect(dialog!.value.outcome?.title).toBe('Moved 2 items to the Zoom trash');
        });

        it('restores an item, takes its row out of the trash and says so', () => {
            s3Service.restore!.mockReturnValue(of(undefined));

            service.restore(zoom, file);

            expect(s3Service.restore).toHaveBeenCalledTimes(1);

            expect(s3Service.restore).toHaveBeenCalledWith(zoom, file.id);
            expect(changes).toEqual([expect.objectContaining({ entry: { row: file, gone: true } })]);
            expect(lastToast()).toEqual(expect.objectContaining({ severity: 'success', summary: 'Restored notes.txt' }));
        });

        it('leaves the row and reports a restore that failed', () => {
            s3Service.restore!.mockReturnValue(throwError(() => new Error('gone')));

            service.restore(zoom, file);

            expect(changes).toEqual([]);
            expect(lastToast().severity).toBe('error');
        });
    });
    describe('where the trash may refuse a file (This PC\'s Recycle Bin)', () => {
        const disk: ConnectionScope = { connectionId: 'this-pc', rootId: 'home', connector: 'disk' };
        const big: ExplorerItem = { ...file, id: 'big.iso', name: 'big.iso' };
        let held: UndoOffer | undefined;

        beforeEach(() => {
            held = undefined;
            undo.offer.mockImplementation((offer: UndoOffer) => held = offer);
            s3Service.capabilities.mockReturnValue({ ...s3Service.capabilities(), trash: true });
            // The connector's own word, as main gives it off Windows.
            (s3Service as any).trashName = 'the Trash';
        });

        it('holds for Undo only what the bin takes, and sends the rest at once, never saying it moved', async () => {
            (s3Service as any).trashTakes = vi.fn(() => of([true, false]));
            service.delete({ storageDescriptor: disk, items: [file, big] });
            await settled();

            expect(s3Service.delete).toHaveBeenCalledTimes(1);
            expect(s3Service.delete).toHaveBeenCalledWith(disk, big.id);
            expect(held?.message).toBe('Moved notes.txt to the Trash');
        });

        it('sends a file the bin will not take at once, with no Undo, and says it was kept on Keep', async () => {
            (s3Service as any).trashTakes = vi.fn(() => of([false]));
            s3Service.delete.mockReturnValue(throwError(() => new DeleteDeclinedError('Too big for the Recycle Bin, or this drive has none.')));
            service.delete({ storageDescriptor: disk, items: [big] });
            await settled();

            expect(undo.offer).not.toHaveBeenCalled();
            expect(lastToast()).toEqual(expect.objectContaining({
                severity: 'info', summary: 'Kept big.iso. Too big for the Recycle Bin, or this drive has none.',
            }));
            // Its row was never taken off screen, so nothing brings it back.
            expect(changes.filter(change => change.staged)).toEqual([]);
        });

        describe('deleted for good', () => {
            let forGood: Mock;
            beforeEach(() => {
                forGood = vi.fn(() => of(null));
                (s3Service as any).deleteForGood = forGood;
            });

            it('sends a file at once: the connector asks, so no prompt here and no Undo', async () => {
                service.delete({ storageDescriptor: disk, items: [file], forGood: true });
                await settled();

                expect(forGood).toHaveBeenCalledWith(disk, file.id);
                expect(s3Service.delete).not.toHaveBeenCalled();
                expect(confirm.ask).not.toHaveBeenCalled();
                expect(undo.offer).not.toHaveBeenCalled();
            });

            it('deletes a folder the same way, and says deleted, not moved', async () => {
                service.delete({ storageDescriptor: disk, items: [folder], forGood: true });
                await settled();

                expect(forGood).toHaveBeenCalledWith(disk, folder.id);
                expect(s3Service.deletePrefix).not.toHaveBeenCalled();
                expect(confirm.ask).not.toHaveBeenCalled();
                expect(dialog!.value.outcome?.title).toMatch(/^Deleted /);
            });

            it('says a file was kept where the person answers Keep', async () => {
                forGood.mockReturnValue(throwError(() => new DeleteDeclinedError('Nothing was deleted.')));
                service.delete({ storageDescriptor: disk, items: [file], forGood: true });
                await settled();

                expect(lastToast()).toEqual(expect.objectContaining({ severity: 'info', summary: 'Kept notes.txt. Nothing was deleted.' }));
            });
        });

        it('shows nothing as gone where the check fails: the delete itself runs and asks', async () => {
            (s3Service as any).trashTakes = vi.fn(() => throwError(() => new Error('the disk service restarted')));
            service.delete({ storageDescriptor: disk, items: [big] });
            await settled();

            expect(undo.offer).not.toHaveBeenCalled();
            expect(s3Service.delete).toHaveBeenCalledWith(disk, big.id);
        });
    });

    describe('on a versioned S3 bucket the owner can see deleted files in', () => {
        const owned: ConnectionScope = { connectionId: 'c1', rootId: 'mybucket', ownsConnection: true };
        let facts: BucketVersioningFacts | null | undefined;

        beforeEach(() => {
            facts = { status: 'ON', canChange: true, deletedFiles: true };
            s3Service.capabilities.mockReturnValue({ ...s3Service.capabilities(), history: true, restore: true });
            TestBed.inject(BucketVersioningStore).peekFacts = () => facts;
        });

        it('says Show deleted brings the file back, in the Undo bar', () => {
            service.delete({ storageDescriptor: owned, items: [file] });

            expect(undo.offer).toHaveBeenCalledWith(expect.objectContaining({
                message: 'Deleted notes.txt', note: 'Deleted files can be restored from Show deleted.',
            }));
        });

        it('says it in the confirmation too, and names the bucket\'s rule where one expires old versions', () => {
            facts = { ...facts!, oldVersionExpiry: 'EXPIRES' };
            service.delete({ storageDescriptor: owned, items: [folder] });

            expect(confirm.ask).toHaveBeenCalledWith(expect.objectContaining({
                restorable: 'Deleted files can be restored from Show deleted until the bucket\'s rule removes them.',
            }));
        });

        it('says nothing new on a suspended bucket, where a delete is for good', () => {
            facts = { ...facts!, status: 'SUSPENDED' };
            service.delete({ storageDescriptor: owned, items: [file] });

            expect(vi.mocked(undo.offer).mock.lastCall![0].note).toBeUndefined();
        });

        it('says nothing new to a share recipient', () => {
            service.delete({ storageDescriptor: { ...owned, ownsConnection: false }, items: [file] });

            expect(vi.mocked(undo.offer).mock.lastCall![0].note).toBeUndefined();
        });

        it('undeletes a file in place: its row stays, no longer deleted', () => {
            s3Service.restore!.mockReturnValue(of(undefined));

            service.restore(owned, { ...file, deleted: true });

            expect(changes).toEqual([expect.objectContaining({ parentId: '', entry: { row: file } })]);
            expect(lastToast()).toEqual(expect.objectContaining({ severity: 'success', summary: 'Restored notes.txt' }));
        });

        it('lists a folder again once it is undeleted, since everything in it came back', () => {
            s3Service.restore!.mockReturnValue(of(undefined));

            service.restore(owned, { ...folder, deleted: true });

            expect(changes).toEqual([
                expect.objectContaining({ entry: { row: folder } }),
                expect.objectContaining({ parentId: folder.id, entryIsFolder: false }),
            ]);
        });

        it('lists a folder again when only some of it came back', () => {
            s3Service.restore!.mockReturnValue(throwError(() => new Error('1 file stays deleted')));

            service.restore(owned, { ...folder, deleted: true });

            expect(changes).toEqual([expect.objectContaining({ parentId: folder.id, entryIsFolder: false })]);
            expect(lastToast()).toEqual(expect.objectContaining({ severity: 'error' }));
        });
    });
});
