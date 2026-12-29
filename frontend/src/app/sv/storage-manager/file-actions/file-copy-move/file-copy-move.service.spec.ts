import type { MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { PageFlush } from '../../common/page-flush';
import { UndoService } from '../undo/undo.service';
import { ActionOverlayService } from '../action-overlay.service';
import { WritePreflightService } from '../write-preflight/write-preflight.service';
import { ConflictPromptService } from '../write-preflight/conflict-prompt.service';
import { concat, EMPTY, finalize, from, Observable, of, Subject, tap, throwError } from 'rxjs';
import { answersLater, ticksDuring } from '../../connectors/s3/testing/fake-s3-client';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { FileCopyMoveService, MAX_CONCURRENT_TRANSFERS, SMALL_OBJECT_COPY_BYTES, SMALL_OBJECT_COPY_CONCURRENCY, } from './file-copy-move.service';
import { Connector } from '../../connectors/connector';
import { FAKE_CAPABILITIES, fakeConnector } from '../../connectors/testing/fake-connector';
import { AnalyticsService } from '../../../../service/analytics.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { BucketSearchService } from '../../search/bucket-search.service';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { FileTransferResult } from './FileTransferResult';
import { TransferProgressData } from './transfer-progress/TransferProgressData';
import { DialogService } from 'primeng/dynamicdialog';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ExplorerChange, FoldersLeft } from '../../common/explorer-change';
import { ConfirmationService } from 'primeng/api';
import { ExplorerPane, ExplorerPanesService } from '../../service/explorer-panes.service';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { spyObj } from '../../../../../testing/spy-obj';
import { MultipartPipelineService } from '../../connectors/s3/multipart-pipeline.service';
import { MultipartTransport } from '../../connectors/s3/multipart-transport';
import { InFlightUploadsService } from '../../service/in-flight-uploads.service';
import { Connection } from '../../service/dto/connection';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { parseExplorerDragPayload } from '../../../common/directives/file-drop-area/explorer-drag-payload';
import { CompletedPart, MultipartTransferRequest, PartRange } from '../../service/dto/multipart';
import { MULTIPART_THRESHOLD_BYTES, RELAY_PART_BYTES, RELAY_PART_CONCURRENCY } from '../../service/multipart-plan';
import { EtagUnreadableError, SourceChangedError } from '../../service/multipart-errors';
import { SourceLinkRefused } from '../../common/fetchable-link';

function dialogServiceSpy(): MockedObject<DialogService> {
    const spy = spyObj<DialogService>('DialogService', ['open']);
    spy.open.mockReturnValue({ onClose: new Subject() } as any);
    return spy;
}

function layoutServiceSpy(): MockedObject<LayoutService> {
    return spyObj<LayoutService>('LayoutService', ['isMobile']);
}

const minimalDescriptor: any = {
    sourceStorageDescriptor: { connectionId: 'cid-1', rootId: 'src-bucket' },
    destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
    copyMoveItemsHandle: {
        action: 'copy',
        sourceItem: { id: 'file.txt', parentId: parentOf('file.txt'), displayPath: 'file.txt', name: 'file.txt', isFolder: false, extension: 'txt' },
    },
    destinationPrefix: '',
    batchId: 'test-batch',
};

const object = (key: string): any => ({ key, bucket: 'src-bucket', size: 1, lastModified: '' });

const folderDescriptor = (): any => ({
    sourceStorageDescriptor: { connectionId: 'cid-1', rootId: 'src-bucket' },
    destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
    copyMoveItemsHandle: {
        action: 'copy',
        sourceItem: { id: 'a/', parentId: '', displayPath: 'a/', name: 'a', isFolder: true, extension: '' },
    },
    destinationPrefix: '',
    batchId: 'test-batch',
});

interface ServiceParts {
    s3Service: MockedObject<Connector>;
    progress: TransferProgressData;
    appMessages: MockedObject<AppMessagesService>;
    analyticsService: MockedObject<AnalyticsService>;
    bucketSearch: MockedObject<BucketSearchService>;
    dialog: MockedObject<DialogService>;
    layout: MockedObject<LayoutService>;
    confirmationService: MockedObject<ConfirmationService>;
    svc: FileCopyMoveService;
    zone: NgZone;
    prompt: MockedObject<ConflictPromptService>;
    undo: MockedObject<UndoService>;
    deletions: FolderDeletions;
}

/** Every FoldersLeft the service publishes from now on. */
function foldersLeftOf(svc: FileCopyMoveService): FoldersLeft[] {
    const left: FoldersLeft[] = [];
    svc.foldersLeft$.subscribe(event => left.push(event));
    return left;
}

function buildService(byConnector: Record<string, Connector> = {}, panes: Partial<ExplorerPane>[] = [], flushMs = 0,
                      saved: Partial<Connection>[] = []): ServiceParts {
    const s3Service = fakeConnector();
    const progress = new TransferProgressData();
    const appMessages = spyObj<AppMessagesService>('AppMessagesService', ['showError', 'showWarn', 'showInfo']);
    const analyticsService = spyObj<AnalyticsService>('AnalyticsService', ['trackFileCopyMove']);
    const bucketSearch = spyObj<BucketSearchService>('BucketSearchService', ['invalidate']);
    const dialog = dialogServiceSpy();
    const layout = layoutServiceSpy();
    const confirmationService = spyObj<ConfirmationService>('ConfirmationService', ['confirm']);
    const zone = new NgZone({ enableLongStackTrace: false });
    const prompt = spyObj<ConflictPromptService>('ConflictPromptService', ['ask']);
    const undo = spyObj<UndoService>('UndoService', ['offer', 'flush']);
    undo.flush.mockReturnValue(null);
    const deletions = new FolderDeletions();
    const svc = new FileCopyMoveService(fakeRegistry(s3Service, byConnector), analyticsService, appMessages, bucketSearch, progress, dialog, layout, confirmationService, spyObj<ActionOverlayService>('ActionOverlayService', ['markOpen', 'markClosed']),
    // The real one drags in three more services; only `panes` is read here.
    { panes } as unknown as ExplorerPanesService, zone, new WritePreflightService(fakeRegistry(s3Service, byConnector), prompt), undo, deletions, new PageFlush(zone, flushMs),
    // The connections saved on this device, which name each one's connector.
    { getDeviceConnection: (id: string) => of(saved.find(c => c.connectionId === id) as Connection) } as Pick<DynamicS3ConnectionService, 'getDeviceConnection'> as DynamicS3ConnectionService);
    return { s3Service, progress, appMessages, analyticsService, bucketSearch, dialog, layout, confirmationService, svc, zone, prompt, undo, deletions } as unknown as ServiceParts;
}

describe('FileCopyMoveService — a folder being deleted', () => {
    const running = { id: 'a/', parentId: '', displayPath: 'a/', name: 'a', isFolder: true, extension: '' };

    it('moves nothing out of it', async () => {
        const { svc, s3Service, appMessages, deletions } = buildService();
        deletions.start({ connectionId: 'cid-1', rootId: 'src-bucket' }, running);

        await svc.copyMove(folderDescriptor());

        expect(s3Service.listPaged).not.toHaveBeenCalled();
        expect(appMessages.showInfo).toHaveBeenCalledTimes(1);
        expect(appMessages.showInfo).toHaveBeenCalledWith('a is being deleted. Try again once it has finished.');
    });

    it('moves nothing into it', async () => {
        const { svc, s3Service, appMessages, deletions } = buildService();
        deletions.start({ connectionId: 'cid-1', rootId: 'dst-bucket' }, running);

        await svc.copyMove({ ...minimalDescriptor, destinationPrefix: 'a/' });

        expect(s3Service.copy).not.toHaveBeenCalled();
        expect(appMessages.showInfo).toHaveBeenCalled();
    });
});

describe('FileCopyMoveService — error handling', () => {
    let s3Service: MockedObject<Connector>;
    let analyticsService: MockedObject<AnalyticsService>;
    let appMessages: MockedObject<AppMessagesService>;
    let bucketSearch: MockedObject<BucketSearchService>;
    let progress: TransferProgressData;
    let svc: FileCopyMoveService;

    beforeEach(() => {
        ({ s3Service, analyticsService, appMessages, bucketSearch, progress, svc } = buildService());
    });

    // The queue runs three files at once, so a declined host would be asked for again with
    // every trio still waiting — seventeen dialogs stacked over the panel for a release of
    // fifty. Someone who declined the host does not want the rest of the batch either.
    it('asks once for a host grant the user declined, not once per batch', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [
                { key: 'a/one.zip' }, { key: 'a/two.zip' }, { key: 'a/three.zip' },
            ] as any }));
        s3Service.copy.mockReturnValue(throwError(() => new HostGrantDeniedError('example.com')));

        void svc.copyMove(folderDescriptor());

        // One attempt, not one per file: every attempt is a prompt.
        expect(s3Service.copy).toHaveBeenCalledTimes(1);
    });

    // A paste dispatches one copyMove per item under one batch id, each with its own
    // settle. Dropping the refusal when the first of them finishes lets the next item
    // put the dialog straight back up.
    it('keeps the refusal while another item of the same paste is still listing', async () => {
        const stillListing = new Subject<any>();
        s3Service.listPaged.mockReturnValueOnce(stillListing.asObservable() as any).mockReturnValueOnce(of({ files: [{ key: 'a/one.zip' }] as any })).mockReturnValueOnce(of({ files: [{ key: 'a/two.zip' }] as any }));
        s3Service.copy.mockReturnValue(throwError(() => new HostGrantDeniedError('example.com')));

        void svc.copyMove(folderDescriptor());
        void svc.copyMove(folderDescriptor());
        await Promise.resolve();
        await Promise.resolve();
        void svc.copyMove(folderDescriptor());

        expect(s3Service.copy).toHaveBeenCalledTimes(1);
    });

    // Retried rows are enqueued straight onto the queue, with no listing and so no settle
    // to drop the refusal. Clicking Retry is someone saying they are ready to be asked.
    it('asks again when a row is retried after the host was declined', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'a/one.zip' }] as any }));
        s3Service.copy.mockReturnValue(throwError(() => new HostGrantDeniedError('example.com')));
        void svc.copyMove(folderDescriptor());
        const asked = vi.mocked(s3Service.copy).mock.calls.length;

        progress.retryAllFailed();

        expect(vi.mocked(s3Service.copy).mock.calls.length).toBeGreaterThan(asked);
    });

    // A cancelled batch never settles — its buffered jobs' promises never resolve — so the
    // entry that settle would have dropped stays for the life of the service.
    it('forgets a declined host when the transfers are cancelled', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'a/one.zip' }] as any }));
        s3Service.copy.mockReturnValue(throwError(() => new HostGrantDeniedError('example.com')));
        void svc.copyMove(folderDescriptor());

        svc.cancelTransfers();

        expect((svc as any).declinedHostGrantByBatch.size).toBe(0);
    });

    it('marks the row failed when the copy fails', () => {
        s3Service.copy.mockReturnValue(throwError(() => ({ name: 'HostNameError', message: 'no route to host' })));

        void svc.copyMove(minimalDescriptor);

        expect(progress.filesProgress[0].failed).toBe(true);
        expect(progress.filesProgress[0].errorMessage).toBe('no route to host');
    });

    // The transfer now starts inside an RxJS next callback, where RxJS swallows a
    // synchronous throw and rethrows it out of band. Unsettled, the paste that is
    // awaiting this keeps its in-flight marker forever and silently refuses the next.
    it('settles when starting the transfer throws', async () => {
        vi.spyOn(progress, 'addItem').mockImplementation(() => {
            throw new Error('boom');
        });

        await expect(svc.copyMove(minimalDescriptor)).resolves.toEqual(false);
        expect(appMessages.showError).toHaveBeenCalled();
    });

    it('does NOT toast and emits result on copyObject success', () => {
        const fileCopiedMoved = { key: 'file.txt',
            destinationObject: { bucket: 'b', key: 'file.txt', size: 1, lastModified: 'x' } } as any;
        s3Service.copy.mockReturnValue(of(fileCopiedMoved));

        const results: any[] = [];
        svc.result$.subscribe(r => results.push(r));
        void svc.copyMove(minimalDescriptor);

        expect(appMessages.showError).not.toHaveBeenCalled();
        expect(results).toEqual([expect.objectContaining(fileCopiedMoved)]);
    });

    it('stamps each result with the connection and bucket at both ends', () => {
        s3Service.copy.mockReturnValue(of({ key: 'file.txt',
            destinationObject: { bucket: 'b', key: 'file.txt', size: 1, lastModified: 'x' } } as any));
        const results: any[] = [];
        svc.result$.subscribe(r => results.push(r));

        void svc.copyMove({
            ...minimalDescriptor,
            sourceStorageDescriptor: { connectionId: 'cid-1', rootId: 'src-bucket', rootPrefix: 'team/' },
        });

        expect(results.length).toBe(1);
        // rootPrefix has to survive: sameScopedStorage compares scope roots, so a stamp
        // that dropped it would make a scoped connection ignore its own result.
        expect(results[0].source).toEqual({
            connectionId: 'cid-1', rootId: 'src-bucket', rootPrefix: 'team/',
        });
        expect(results[0].destination).toEqual({
            connectionId: minimalDescriptor.destinationStorageDescriptor.connectionId,
            rootId: minimalDescriptor.destinationStorageDescriptor.rootId,
            rootPrefix: undefined,
        });
    });

    it('does not report a skipped transfer', () => {
        s3Service.copy.mockReturnValue(of({ skipped: true } as any));
        const seen: FileTransferResult[] = [];
        svc.result$.subscribe(r => seen.push(r));

        void svc.copyMove(minimalDescriptor);

        expect(seen).toEqual([]);
        expect(bucketSearch.invalidate).not.toHaveBeenCalled();
        expect(analyticsService.trackFileCopyMove).not.toHaveBeenCalled();
    });
});

describe('FileCopyMoveService — destination keys', () => {
    let s3Service: MockedObject<Connector>;
    let svc: FileCopyMoveService;

    const sd: any = { connectionId: 'cid-1', rootId: 'bucket' };
    const scoped: any = { connectionId: 'cid-1', rootId: 'bucket', rootPrefix: 'team/docs/' };

    beforeEach(() => {
        ({ s3Service, svc } = buildService());
        s3Service.copy.mockReturnValue(of({} as any));
    });

    function copy(descriptor: any): void {
        void svc.copyMove(descriptor);
    }

    it('copies a file into the destination prefix', () => {
        copy({
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: sd,
            destinationPrefix: 'target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: 'a/b/notes.txt', parentId: parentOf('a/b/notes.txt'), displayPath: 'a/b/notes.txt', name: 'notes.txt', isFolder: false, extension: 'txt' },
            },
        });

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'target/notes.txt', false, sd, expect.any(Function));
    });

    // Without it the transfer runs on the source connection against the destination's
    // bucket name, writing to the wrong server and reporting success.
    it('forwards the destination storage descriptor', () => {
        const other: any = { connectionId: 'cid-2', rootId: 'other-bucket' };

        copy({
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: other,
            destinationPrefix: 'target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: 'a/notes.txt', parentId: parentOf('a/notes.txt'), displayPath: 'a/notes.txt', name: 'notes.txt', isFolder: false, extension: 'txt' },
            },
        });

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'other-bucket', 'target/notes.txt', false, other, expect.any(Function));
    });

    // A folder copy must keep the folder itself at the destination:
    // 'a/b/' dropped on 'target/' produces 'target/b/...', not 'target/...'.
    it('preserves the source folder name when moving a folder', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'a/b/c/notes.txt' } as any] }));

        copy({
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: sd,
            destinationPrefix: 'target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'move',
                sourceItem: { id: 'a/b/', parentId: parentOf('a/b/'), displayPath: 'a/b/', name: 'b', isFolder: true, extension: '' },
            },
        });

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'target/b/c/notes.txt', true, sd, expect.any(Function));
    });

    // A connector may address a folder by something that is not its name: a GitHub release
    // by a number, a branch with the slash in its name escaped. Taking the destination
    // folder from the id would write those into the bucket, under a name the pane never
    // showed and the user would have to hunt for.
    it('names the destination folder after the folder, not after its id', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'releases/189234011/app.exe' } as any] }));

        copy({
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: sd,
            destinationPrefix: 'target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: 'releases/189234011/', parentId: 'releases/',
                    displayPath: 'releases/v1.2.3/', name: 'v1.2.3',
                    isFolder: true, extension: '' },
            },
        });

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'target/v1.2.3/app.exe', false, sd, expect.any(Function));
    });

    // A branch called 'release/2.1' becomes two folders at the destination, because a
    // slash is a separator there. The row the pane draws before the refresh has to name
    // the child it will actually find, or it shows a folder that then disappears.
    it('names the destination row after the first segment of a slashed name', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'code/release%2F2.1/src/a.ts' } as any] }));
        const rows: string[] = [];
        svc.changes$.subscribe(c => rows.push((c.entry.row as any).name));

        copy({
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: sd,
            destinationPrefix: 'target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: 'code/release%2F2.1/', parentId: 'code/',
                    displayPath: 'code/release/2.1/', name: 'release/2.1',
                    isFolder: true, extension: '' },
            },
        });
        await Promise.resolve();

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'target/release/2.1/src/a.ts', false, sd, expect.any(Function));
        expect(rows).toEqual(['release']);
    });

    // The folder tree's root row is named after the bucket while its id is empty, so the
    // name is not a segment of the keys underneath it and must not be prepended to them.
    it('copies a whole bucket without gluing its name onto every key', () => {
        const other: any = { connectionId: 'cid-2', rootId: 'other-bucket' };
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'a/b/c.txt' } as any] }));

        copy({
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: other,
            destinationPrefix: 'target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: '', parentId: '', displayPath: '', name: 'bucket',
                    isFolder: true, extension: '' },
            },
        });

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'other-bucket', 'target/a/b/c.txt', false, other, expect.any(Function));
    });

    it('copies into the bucket root when the destination prefix is empty', () => {
        copy({
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: sd,
            destinationPrefix: '',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: 'a/notes.txt', parentId: parentOf('a/notes.txt'), displayPath: 'a/notes.txt', name: 'notes.txt', isFolder: false, extension: 'txt' },
            },
        });

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'notes.txt', false, sd, expect.any(Function));
    });

    // Both sides arrive absolute now: the item carries its id, and the caller
    // converted the destination at its own call site.
    it('passes both the source id and the destination through on a scoped connection', () => {
        copy({
            sourceStorageDescriptor: scoped,
            destinationStorageDescriptor: scoped,
            destinationPrefix: 'team/docs/target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: 'team/docs/a/notes.txt', parentId: 'team/docs/a/',
                    displayPath: 'a/notes.txt',
                    name: 'notes.txt', isFolder: false, extension: 'txt' },
            },
        });

        const [, sourceObject, , destinationKey] = vi.mocked(s3Service.copy).mock.lastCall;
        expect((sourceObject as any).key).toBe('team/docs/a/notes.txt');
        expect(destinationKey).toBe('team/docs/target/notes.txt');
    });

    const tenFiles = () => Array.from({ length: 10 }, (_, i) => ({ bucket: 'b', key: `src/f${i}.txt`, size: 1, lastModified: '' }));

    const copyFolder = () => copy({
        sourceStorageDescriptor: { connectionId: 'c', rootId: 'b' } as any,
        destinationStorageDescriptor: { connectionId: 'c', rootId: 'b' } as any,
        destinationPrefix: 'target/',
        batchId: 'test-batch',
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: 'src/', parentId: parentOf('src/'), displayPath: 'src/', name: 'src', isFolder: true, extension: '' },
        },
    });

    describe('small objects, which wait on round trips rather than bytes', () => {
        const sized = (count: number, size: number, prefix = 'src/f') => Array.from({ length: count }, (_, i) => ({ key: `${prefix}${i}.txt`, bucket: 'b', size, lastModified: '' }));

        it(`run ${SMALL_OBJECT_COPY_CONCURRENCY} at once`, () => {
            s3Service.listPaged.mockReturnValue(of({ files: sized(10, SMALL_OBJECT_COPY_BYTES) }));
            let started = 0;
            s3Service.copy.mockImplementation(() => new Observable(() => { started++; }));

            copyFolder();

            expect(started).toBe(SMALL_OBJECT_COPY_CONCURRENCY);
        });

        it(`leave larger ones at ${MAX_CONCURRENT_TRANSFERS} at once, in a lane of their own`, () => {
            s3Service.listPaged.mockReturnValue(of({
                files: [...sized(10, SMALL_OBJECT_COPY_BYTES + 1, 'src/big'), ...sized(10, 1)],
            }));
            const started: string[] = [];
            s3Service.copy.mockImplementation((_scope: any, object: any) => new Observable(() => { started.push(object.key); }));

            copyFolder();

            expect(started.filter(key => key.startsWith('src/big')).length).toBe(MAX_CONCURRENT_TRANSFERS);
            expect(started.filter(key => !key.startsWith('src/big')).length, 'small objects do not wait behind the large ones').toBe(SMALL_OBJECT_COPY_CONCURRENCY);
        });

        it(`leave a copy to another connector at ${MAX_CONCURRENT_TRANSFERS} at once`, () => {
            const drive = fakeConnector();
            drive.upload.mockReturnValue(new Observable(() => { }));
            const parts = buildService({ drive });
            parts.s3Service.listPaged.mockReturnValue(of({ files: sized(10, 1) }));
            let started = 0;
            parts.s3Service.downloadStream.mockImplementation(() => new Observable(() => { started++; }));

            void parts.svc.copyMove({
                ...folderDescriptor(),
                destinationStorageDescriptor: { connectionId: 'drive:a@b.c', connector: 'drive', rootId: 'folder1' },
            });

            expect(started).toBe(MAX_CONCURRENT_TRANSFERS);
        });

        it('count an object of unknown size as large', () => {
            s3Service.listPaged.mockReturnValue(of({ files: sized(10, undefined) }));
            let started = 0;
            s3Service.copy.mockImplementation(() => new Observable(() => { started++; }));

            copyFolder();

            expect(started).toBe(MAX_CONCURRENT_TRANSFERS);
        });
    });

    // The paste executor calls copyMove once per clipboard item, so a bound that
    // lives inside one call does not bind a multi-item paste at all.
    it('bounds transfers across separate dispatches, not just within one', () => {
        let started = 0;
        s3Service.copy.mockImplementation(() => new Observable(() => { started++; }));

        for (let i = 0; i < 10; i++) {
            copy({
                sourceStorageDescriptor: { connectionId: 'c', rootId: 'b' } as any,
                destinationStorageDescriptor: { connectionId: 'c', rootId: 'b' } as any,
                destinationPrefix: 'target/',
                batchId: 'test-batch',
                copyMoveItemsHandle: {
                    action: 'copy',
                    sourceItem: { id: `f${i}.txt`, parentId: '',
                        displayPath: `f${i}.txt`, name: `f${i}.txt`, isFolder: false, extension: 'txt' },
                },
            });
        }

        expect(started).toBe(MAX_CONCURRENT_TRANSFERS);
    });

    // A capped mergeMap buffers the value and projects at dequeue; a key computed
    // upstream would be the last file's for every buffered file.
    it('gives every file its own destination key past the cap', () => {
        s3Service.listPaged.mockReturnValue(of({ files: tenFiles() }));
        // The inners must stay open, or every one completes before the next value
        // arrives, the buffer never fills, and the cap is never exercised.
        const finish: Array<() => void> = [];
        s3Service.copy.mockImplementation((_sd: any, obj: any) => new Observable<any>(observer => {
            finish.push(() => {
                observer.next({ sourceObject: obj, destinationObject: obj, moved: false });
                observer.complete();
            });
        }));

        copyFolder();
        while (finish.length) {
            finish.shift()!();
        }

        const keys = vi.mocked(s3Service.copy).mock.calls.map(args => args[3]);
        expect(new Set(keys).size).toBe(10);
    });

    it('copies every object exactly once across a multi-page folder listing', () => {
        // The paged operation is self-draining: ONE subscription emits both pages.
        s3Service.listPaged.mockReturnValue(of({ files: [{ bucket: 'b', key: 'src/a.txt', size: 1, lastModified: '' }], nextContinuationToken: 't1' }, { files: [{ bucket: 'b', key: 'src/b.txt', size: 1, lastModified: '' }] }));
        s3Service.copy.mockImplementation((_sd: any, obj: any) => of({ sourceObject: obj, destinationObject: obj, moved: false } as any));

        copy({
            sourceStorageDescriptor: { connectionId: 'c', rootId: 'b' } as any,
            destinationStorageDescriptor: { connectionId: 'c', rootId: 'b' } as any,
            destinationPrefix: 'target/',
            batchId: 'test-batch',
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: 'src/', parentId: parentOf('src/'), displayPath: 'src/', name: 'src', isFolder: true, extension: '' },
            },
        });

        expect(s3Service.listPaged).toHaveBeenCalledTimes(1);
        expect(s3Service.copy).toHaveBeenCalledTimes(2);
        expect(s3Service.copy).toHaveBeenCalledWith({ connectionId: 'c', rootId: 'b' } as any, expect.anything(), 'b', 'target/src/a.txt', false, expect.anything(), expect.any(Function));
        expect(s3Service.copy).toHaveBeenCalledWith({ connectionId: 'c', rootId: 'b' } as any, expect.anything(), 'b', 'target/src/b.txt', false, expect.anything(), expect.any(Function));
    });
});

// The two view-level downgrades (the drop directive, the paste executor) are not this
// service, which is where the delete is actually issued.
describe('FileCopyMoveService — cross-connection move clamp', () => {
    let s3Service: MockedObject<Connector>;
    let svc: FileCopyMoveService;

    const here: any = { connectionId: 'cid-1', rootId: 'bucket' };
    const elsewhere: any = { connectionId: 'cid-2', rootId: 'other-bucket' };

    const move = (source: any, destination: any): any => ({
        sourceStorageDescriptor: source,
        destinationStorageDescriptor: destination,
        destinationPrefix: 'target/',
        batchId: 'test-batch',
        copyMoveItemsHandle: {
            action: 'move',
            sourceItem: { id: 'a/notes.txt', parentId: parentOf('a/notes.txt'), displayPath: 'a/notes.txt', name: 'notes.txt', isFolder: false, extension: 'txt' },
        },
    });

    beforeEach(() => {
        ({ s3Service, svc } = buildService());
        s3Service.copy.mockReturnValue(of({} as any));
    });

    it('runs a move out of another connection as a copy, deleting nothing', () => {
        void svc.copyMove(move(elsewhere, here));

        expect(s3Service.copy).toHaveBeenCalledTimes(1);
        expect(vi.mocked(s3Service.copy).mock.lastCall[4], 'deleteAfterCopy').toBe(false);
    });

    it('still deletes on a move inside one connection', () => {
        void svc.copyMove(move(here, here));

        expect(vi.mocked(s3Service.copy).mock.lastCall[4], 'deleteAfterCopy').toBe(true);
    });
});

describe('FileCopyMoveService — a folder copied into itself through another connection', () => {
    const FILES = 5;
    let bucket: Set<string>;
    let parts: ServiceParts;

    const descriptor = (destinationPrefix: string, sourceId = 'a/', rootId = 'bucket'): any => ({
        sourceStorageDescriptor: { connectionId: 'cid-1', rootId: 'bucket' },
        destinationStorageDescriptor: { connectionId: 'cid-2', rootId },
        destinationPrefix,
        batchId: 'test-batch',
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: sourceId, parentId: '', displayPath: sourceId, name: 'a', isFolder: true, extension: '' },
        },
    });

    beforeEach(() => {
        parts = buildService();
        bucket = new Set(Array.from({ length: FILES }, (_, i) => `a/${i}`));
        // A live bucket: each page is read as the listing reaches it, two keys at a time, in key
        // order, and a copy shows up in it. Stops at 50 so that a runaway copy fails, not hangs.
        parts.s3Service.listPaged.mockImplementation((_scope, prefix) => {
            const page = async function* () {
                let after = '';
                for (;;) {
                    await new Promise(resolve => setTimeout(resolve));
                    const keys = [...bucket].filter(key => key.startsWith(prefix) && key > after).sort().slice(0, 2);
                    if (keys.length === 0 || bucket.size > 50) { return; }
                    after = keys[keys.length - 1];
                    yield { files: keys.map(key => ({ ...object(key), bucket: 'bucket' })) };
                }
            };
            return from(page()) as any;
        });
        parts.s3Service.copy.mockImplementation((_scope, source, rootId, key) => {
            if (rootId === 'bucket') { bucket.add(key); }
            return of({ sourceObject: source, destinationObject: { ...source, key }, moved: false } as any);
        });
        parts.s3Service.sameBucket!.mockReturnValue(of(true));
    });

    for (const [where, prefix] of [['below itself', 'a/z/'], ['itself', 'a/'], ['below itself, without its slash', 'a/z']]) {
        it(`refuses it into ${where}, writing nothing`, async () => {
            await expect(parts.svc.copyMove(descriptor(prefix))).resolves.toBe(false);

            expect(bucket.size).toBe(FILES);
            expect(parts.s3Service.copy).not.toHaveBeenCalled();
            expect(parts.appMessages.showWarn).toHaveBeenCalledTimes(1);
            expect(parts.appMessages.showWarn).toHaveBeenCalledWith('Cannot copy here — a folder cannot be copied into itself.');
        });
    }

    it('refuses it before asking about names the destination holds', async () => {
        await expect(parts.svc.copyMoveChecked([descriptor('a/z/')])).resolves.toEqual([false]);

        expect(parts.s3Service.listItems).not.toHaveBeenCalled();
        expect(parts.s3Service.copy).not.toHaveBeenCalled();
    });

    it('copies it where the two connections are different servers', async () => {
        parts.s3Service.sameBucket!.mockReturnValue(of(false));
        parts.s3Service.copy.mockReturnValue(of({ destinationObject: object('x') } as any));

        await expect(parts.svc.copyMove(descriptor('a/z/'))).resolves.toBe(true);

        expect(parts.s3Service.copy).toHaveBeenCalledTimes(FILES);
    });

    describe('between two roots of one connection that name one place', () => {
        const home = (): any => ({
            ...descriptor('Backup/', 'Documents/'),
            sourceStorageDescriptor: { connectionId: 'this-pc', rootId: 'home' },
            destinationStorageDescriptor: { connectionId: 'this-pc', rootId: 'documents' },
        });

        it('refuses a copy into itself, as the connector says', async () => {
            const holds = vi.fn((outer: any) => of(outer.rootId === 'home'));
            (parts.s3Service as any).holds = holds;
            const into = home();

            await expect(parts.svc.copyMove(into)).resolves.toBe(false);

            expect(holds).toHaveBeenCalledWith(into.sourceStorageDescriptor, 'Documents/', into.destinationStorageDescriptor, 'Backup/Documents/');
            expect(parts.s3Service.copy).not.toHaveBeenCalled();
            expect(parts.appMessages.showWarn).toHaveBeenCalledWith('Cannot copy here — a folder cannot be copied into itself.');
        });

        it('refuses a copy onto itself through the other root', async () => {
            (parts.s3Service as any).holds = vi.fn(() => of(true));

            await expect(parts.svc.copyMove(home())).resolves.toBe(false);

            expect(parts.s3Service.copy).not.toHaveBeenCalled();
            expect(parts.appMessages.showWarn).toHaveBeenCalledWith('Cannot copy here — it is already there.');
        });

        it('refuses it where the connector cannot say', async () => {
            (parts.s3Service as any).holds = vi.fn(() => throwError(() => new Error('the disk service restarted')));

            await expect(parts.svc.copyMove(home())).resolves.toBe(false);

            expect(parts.s3Service.copy).not.toHaveBeenCalled();
        });
    });

    // The question can cost a backend call.
    it('asks nothing about a copy that cannot land inside itself', async () => {
        await parts.svc.copyMove(descriptor('ab/'));
        await parts.svc.copyMove(descriptor('a/z/', 'a/', 'another-bucket'));

        expect(parts.s3Service.sameBucket).not.toHaveBeenCalled();
        expect(parts.appMessages.showWarn).not.toHaveBeenCalled();
    });
});

describe('FileCopyMoveService — same-place guard', () => {
    let s3Service: MockedObject<Connector>;
    let appMessages: MockedObject<AppMessagesService>;
    let svc: FileCopyMoveService;
    let progress: TransferProgressData;

    const sd: any = { connectionId: 'cid-1', rootId: 'bucket' };
    const otherBucket: any = { connectionId: 'cid-1', rootId: 'other-bucket' };
    const movedTo = (obj: any) => of({ moved: true,
        destinationObject: { bucket: 'b', key: 'target/' + obj.key, size: 1, lastModified: 'x' } } as any);

    function folderItem(key: string): ExplorerItem {
        return { id: key, parentId: parentOf(key), displayPath: key, name: key.replace(/\/$/, '').split('/').pop()!, isFolder: true, extension: '' };
    }

    function fileItem(key: string): ExplorerItem {
        return { id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop()!, isFolder: false, extension: '' };
    }

    function descriptorFor(item: ExplorerItem, destinationPrefix: string, action: 'move' | 'copy' = 'move'): any {
        return {
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: sd,
            destinationPrefix,
            batchId: 'test-batch',
            copyMoveItemsHandle: { action, sourceItem: item },
        };
    }

    function crossBucket(item: ExplorerItem, destinationPrefix: string): any {
        return {
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: otherBucket,
            destinationPrefix,
            batchId: 'test-batch',
            copyMoveItemsHandle: { action: 'copy', sourceItem: item },
        };
    }

    beforeEach(() => {
        ({ s3Service, appMessages, svc, progress } = buildService());
        s3Service.copy.mockReturnValue(of({} as any));
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'photos/a.txt', bucket: 'b' }] } as any));
    });

    it('refuses a folder copied into its own descendant', () => {
        void svc.copyMove(descriptorFor(folderItem('photos/'), 'photos/2024/'));

        expect(s3Service.copy).not.toHaveBeenCalled();
        expect(appMessages.showWarn).toHaveBeenCalled();
    });

    it('words the refusal toast by the action, not always "move"', () => {
        void svc.copyMove(descriptorFor(folderItem('photos/'), 'photos/2024/', 'copy'));

        expect(appMessages.showWarn).toHaveBeenCalledWith(expect.stringMatching(/^Cannot copy here/));
    });

    // A file's key has no trailing slash, so an unguarded startsWith refuses this.
    it('allows a file whose name prefixes the destination folder', () => {
        void svc.copyMove(descriptorFor(fileItem('photos'), 'photos-backup/'));

        expect(s3Service.copy).toHaveBeenCalled();
    });

    // Two buckets can hold the same path.
    it('allows a folder into a same-named descendant path in another bucket', () => {
        void svc.copyMove(crossBucket(folderItem('photos/'), 'photos/2024/'));

        expect(s3Service.copy).toHaveBeenCalled();
    });

    it('resolves no chain for a cross-storage transfer', () => {
        // The !sameStorage clause decides before any chain is read, so a failing
        // destination connector must not be able to abort a cross-bucket transfer.
        s3Service.ancestors.mockReturnValue(throwError(() => new Error('boom')));

        void svc.copyMove(crossBucket(folderItem('photos/'), 'photos/2024/'));

        expect(s3Service.ancestors).not.toHaveBeenCalled();
        expect(s3Service.copy).toHaveBeenCalled();
    });

    it('publishes both sides of a move', async () => {
        s3Service.copy.mockReturnValue(of({ moved: true,
            destinationObject: { bucket: 'b', key: 'target/x.txt', size: 1, lastModified: 'x' } } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));

        await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'move'));

        expect(changes).toEqual([
            expect.objectContaining({ parentId: 'target/', entryIsFolder: false }),
            expect.objectContaining({ parentId: 'a/', entryIsFolder: false }),
        ]);
    });

    it('publishes a moved folder\'s source side once, after its last object', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [
                { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2.jpg', bucket: 'b' },
                { key: 'a/photos/3.jpg', bucket: 'b' },
            ] } as any));
        s3Service.copy.mockImplementation((_sd: any, obj: any) => of({ moved: true,
            destinationObject: { bucket: 'b', key: 'target/' + obj.key, size: 1, lastModified: 'x' } } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));
        const folder = folderItem('a/photos/');

        await svc.copyMove(descriptorFor(folder, 'target/', 'move'));

        const sourceSide = changes.filter(c => c.parentId === 'a/');
        expect(sourceSide).toEqual([expect.objectContaining({ entryIsFolder: true })]);
        expect(changes[changes.length - 1]).toBe(sourceSide[0]);
        // Named, so a view that does not show it has nothing to re-list.
        expect(sourceSide[0].entry).toEqual({ row: folder, gone: true });
    });

    // The listing ends first, so the last object's own report settles the batch, inside its job.
    for (const count of [1, 3]) {
        it(`names a moved folder of ${count} gone when its copies answer after the listing ends`, async () => {
            s3Service.listPaged.mockReturnValue(of({ files: Array.from({ length: count }, (_, i) => ({ key: `a/photos/${i}.jpg`, bucket: 'b' })) } as any));
            s3Service.copy.mockImplementation((_sd: any, obj: any) => from(Promise.resolve({ moved: true,
                destinationObject: { bucket: 'b', key: 'target/' + obj.key, size: 1, lastModified: 'x' } } as any)));
            const changes: ExplorerChange[] = [];
            svc.changes$.subscribe(c => changes.push(c));
            const folder = folderItem('a/photos/');

            await svc.copyMove(descriptorFor(folder, 'target/', 'move'));

            const sourceSide = changes.filter(c => c.parentId === 'a/');
            expect(sourceSide).toEqual([expect.objectContaining({ entry: { row: folder, gone: true } })]);
            expect(changes[changes.length - 1], 'after its objects\' own changes').toBe(sourceSide[0]);
        });
    }

    it('names no folder gone when some of its objects stayed behind', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [
                { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2.jpg', bucket: 'b' },
            ] } as any));
        s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key.endsWith('2.jpg')
            ? throwError(() => new Error('Access Denied'))
            : of({ moved: true,
                destinationObject: { bucket: 'b', key: 'target/' + obj.key, size: 1, lastModified: 'x' } } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));

        await svc.copyMove(descriptorFor(folderItem('a/photos/'), 'target/', 'move'));

        const sourceSide = changes.filter(c => c.parentId === 'a/');
        expect(sourceSide.length).toBe(1);
        expect(sourceSide[0].entry).toBeUndefined();
    });

    describe('a moved folder\'s source side', () => {
        const folder = () => folderItem('a/photos/');
        const sourceSide = (changes: ExplorerChange[]) => changes.filter(c => c.parentId === 'a/');
        let changes: ExplorerChange[];

        beforeEach(() => {
            changes = [];
            svc.changes$.subscribe(c => changes.push(c));
            s3Service.listPaged.mockReturnValue(of({ files: [
                    { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2.jpg', bucket: 'b' },
                ] } as any));
        });

        // The folder's own row stays while anything is left in it.
        it('does not name the folder gone while objects are still leaving', () => {
            const second = new Subject<any>();
            s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key.endsWith('1.jpg') ? movedTo(obj) : second);

            void svc.copyMove(descriptorFor(folder(), 'target/', 'move'));

            expect(sourceSide(changes)).toEqual([]);
        });

        it('names each object gone from the folder it sat in, as it leaves', () => {
            s3Service.listPaged.mockReturnValue(of({ files: [
                    { key: 'a/photos/', bucket: 'b' },
                    { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2024/2.jpg', bucket: 'b' },
                ] } as any));
            const last = new Subject<any>();
            s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key.endsWith('2.jpg') ? last : movedTo(obj));

            void svc.copyMove(descriptorFor(folder(), 'target/', 'move'));

            const gone = changes.filter(c => c.entry?.gone).map(c => [c.parentId, c.entry!.row.id]);
            // Not the folder's own marker: the folder is there until its last object leaves.
            expect(gone).toEqual([['a/photos/', 'a/photos/1.jpg']]);
        });

        // WebDAV moves each file and leaves the collections behind: the folder is still there.
        it('names no folder gone where empty folders outlive their contents', async () => {
            s3Service.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, emptyFoldersVanish: false } as any);
            s3Service.copy.mockImplementation((_sd: any, obj: any) => movedTo(obj));

            await svc.copyMove(descriptorFor(folder(), 'target/', 'move'));

            expect(sourceSide(changes).length).toBe(1);
            expect(sourceSide(changes)[0].entry).toBeUndefined();
        });

        it('names no folder gone when the connector skipped one of its objects', async () => {
            s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key.endsWith('2.jpg')
                ? of({ skipped: true } as any) : movedTo(obj));

            await svc.copyMove(descriptorFor(folder(), 'target/', 'move'));

            expect(sourceSide(changes).length).toBe(1);
            expect(sourceSide(changes)[0].entry).toBeUndefined();
        });

        it('is published when the move is stopped part way', () => {
            s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key.endsWith('1.jpg') ? movedTo(obj) : new Subject<any>());
            void svc.copyMove(descriptorFor(folder(), 'target/', 'move'));

            svc.cancelTransfers();

            expect(sourceSide(changes).length).toBe(1);
            expect(sourceSide(changes)[0].entry).toBeUndefined();
        });

        it('is published again for an object retried after the folder settled', async () => {
            let call = 0;
            s3Service.copy.mockImplementation((_sd: any, obj: any) => ++call === 2 ? throwError(() => new Error('nope')) : movedTo(obj));
            await svc.copyMove(descriptorFor(folder(), 'target/', 'move'));
            changes.length = 0;

            progress.retryAllFailed();

            expect(sourceSide(changes).length).toBe(1);
        });
    });

    // Azure with a hierarchical namespace: a directory outlives its files until it is deleted.
    describe('where the storage keeps an emptied folder', () => {
        const folder = () => folderItem('a/photos/');
        const removal = () => vi.mocked(s3Service.removeEmptiedFolders!);
        const sourceSide = () => changes.filter(c => c.parentId === 'a/');
        let changes: ExplorerChange[];
        let left: FoldersLeft[];

        beforeEach(() => {
            changes = [];
            svc.changes$.subscribe(c => changes.push(c));
            left = foldersLeftOf(svc);
            s3Service.removeEmptiedFolders = vi.fn(() => of([])) as any;
            s3Service.copy.mockImplementation((_sd: any, obj: any) => movedTo(obj));
            s3Service.listPaged.mockReturnValue(of({ files: [
                    { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2024/12/2.jpg', bucket: 'b' },
                ] } as any));
        });

        it('has the folders its files left removed, and no folder above, before the move ends', async () => {
            const removed = new Subject<string[]>();
            removal().mockReturnValue(removed);
            let ended = false;
            const move = svc.copyMove(descriptorFor(folder(), 'target/', 'move')).then(ok => { ended = true; return ok; });
            await new Promise(resolve => setTimeout(resolve, 20));

            expect(removal()).toHaveBeenCalledTimes(1);
            expect([...removal().mock.calls[0][1]].sort()).toEqual(['a/photos/', 'a/photos/2024/', 'a/photos/2024/12/']);
            expect([ended, sourceSide(), left]).toEqual([false, [], []]);

            removed.next([]);
            expect(await move).toBe(true);
            expect(sourceSide().map(c => c.entry?.gone)).toEqual([true]);
            expect(left.length).toBe(1);
        });

        it('does not name the folder gone when the storage kept it', async () => {
            removal().mockReturnValue(of(['a/photos/']));

            expect(await svc.copyMove(descriptorFor(folder(), 'target/', 'move'))).toBe(true);

            expect(sourceSide().map(c => c.entry)).toEqual([undefined]);
        });

        it('ends the move as done when the removal fails, with the folder still shown', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            removal().mockReturnValue(throwError(() => new Error('offline')));

            expect(await svc.copyMove(descriptorFor(folder(), 'target/', 'move'))).toBe(true);

            expect(sourceSide().map(c => c.entry)).toEqual([undefined]);
        });

        it('leaves out a folder nothing moved out of', async () => {
            s3Service.copy.mockImplementation((_sd: any, obj: any) =>
                obj.key.endsWith('2.jpg') ? throwError(() => new Error('nope')) : movedTo(obj));

            await svc.copyMove(descriptorFor(folder(), 'target/', 'move'));

            expect(removal().mock.calls.map(call => call[1])).toEqual([['a/photos/']]);
        });

        it('removes the rest once a failed object is retried', async () => {
            let failing = true;
            s3Service.copy.mockImplementation((_sd: any, obj: any) =>
                failing && obj.key.endsWith('2.jpg') ? throwError(() => new Error('nope')) : movedTo(obj));
            removal().mockReturnValueOnce(of(['a/photos/']));
            await svc.copyMove(descriptorFor(folder(), 'target/', 'move'));
            failing = false;
            left.length = 0;

            progress.retryAllFailed();
            await new Promise(resolve => setTimeout(resolve, 20));

            expect([...removal().mock.calls[1][1]].sort()).toEqual(['a/photos/', 'a/photos/2024/', 'a/photos/2024/12/']);
            expect(left.length).toBe(1);
        });

        it('removes what a stopped move had emptied, before the views are told', async () => {
            const removed = new Subject<string[]>();
            removal().mockReturnValue(removed);
            s3Service.copy.mockImplementation((_sd: any, obj: any) =>
                obj.key.endsWith('2.jpg') ? movedTo(obj) : new Subject<any>());
            void svc.copyMove(descriptorFor(folder(), 'target/', 'move'));

            svc.cancelTransfers();

            expect(removal()).toHaveBeenCalledTimes(1);
            expect(left).toEqual([]);
            removed.next(['a/photos/']);
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(left.length).toBe(1);
            expect(sourceSide().map(c => c.entry)).toEqual([undefined]);
        });

        it('removes nothing for a copy, nor the folder a loose file left', async () => {
            await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'move'));
            s3Service.copy.mockImplementation((_sd: any, obj: any) => of({ moved: false, destinationObject: obj } as any));
            await svc.copyMove(descriptorFor(folder(), 'target/', 'copy'));

            expect(removal()).not.toHaveBeenCalled();
        });
    });

    // A folder emptied by a move is gone (an S3 prefix exists only while a key sits under it),
    // and only a listing can say so: the views list once, when the moves out of that storage end.
    describe('the folders moves left', () => {
        let left: FoldersLeft[];

        beforeEach(() => {
            left = foldersLeftOf(svc);
            s3Service.copy.mockImplementation((_sd: any, obj: any) => movedTo(obj));
        });

        it('are published once, when the move ends, naming every folder an object left', async () => {
            s3Service.listPaged.mockReturnValue(of({ files: [
                    { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2024/2.jpg', bucket: 'b' },
                    { key: 'a/photos/2024/3.jpg', bucket: 'b' },
                ] } as any));

            await svc.copyMove(descriptorFor(folderItem('a/photos/'), 'target/', 'move'));

            expect(left.length).toBe(1);
            expect(left[0].storage).toEqual(expect.objectContaining({ connectionId: 'cid-1', rootId: 'bucket' }));
            expect([...left[0].folderIds].sort()).toEqual(['a/', 'a/photos/', 'a/photos/2024/']);
        });

        it('are not published while an object is still moving', () => {
            const last = new Subject<any>();
            s3Service.listPaged.mockReturnValue(of({ files: [
                    { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2.jpg', bucket: 'b' },
                ] } as any));
            s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key.endsWith('2.jpg') ? last : movedTo(obj));

            void svc.copyMove(descriptorFor(folderItem('a/photos/'), 'target/', 'move'));

            expect(left).toEqual([]);
        });

        it('are not published for a copy, which left nothing', async () => {
            s3Service.copy.mockImplementation((_sd: any, obj: any) => of({ moved: false,
                destinationObject: { bucket: 'b', key: 'target/' + obj.key, size: 1, lastModified: 'x' } } as any));

            await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'copy'));

            expect(left).toEqual([]);
        });

        // WebDAV and Drive folders outlive their contents: nothing there can empty away.
        it('are not published where empty folders outlive their contents', async () => {
            s3Service.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, emptyFoldersVanish: false } as any);

            await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'move'));

            expect(left).toEqual([]);
        });

        it('are published when the move is stopped part way, for what left before the stop', () => {
            s3Service.listPaged.mockReturnValue(of({ files: [
                    { key: 'a/photos/1.jpg', bucket: 'b' }, { key: 'a/photos/2.jpg', bucket: 'b' },
                ] } as any));
            s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key.endsWith('1.jpg') ? movedTo(obj) : new Subject<any>());
            void svc.copyMove(descriptorFor(folderItem('a/photos/'), 'target/', 'move'));

            svc.cancelTransfers();

            expect(left.length).toBe(1);
            expect([...left[0].folderIds].sort()).toEqual(['a/', 'a/photos/']);
        });

        // After the object's own change: a view that has not yet dropped the row would find the
        // folder still holding it, and leave it on screen.
        it('are published for an object retried after the move ended, after its own change', async () => {
            let call = 0;
            s3Service.copy.mockImplementation((_sd: any, obj: any) => ++call === 1 ? throwError(() => new Error('nope')) : movedTo(obj));
            await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'move'));
            expect(left, 'nothing left: the object failed').toEqual([]);
            const seen: string[] = [];
            svc.changes$.subscribe(c => seen.push(`change ${c.parentId}`));
            svc.foldersLeft$.subscribe(event => seen.push(`left ${event.folderIds.join()}`));

            progress.retryAllFailed();

            expect(left.length).toBe(1);
            expect(left[0].folderIds).toEqual(['a/']);
            expect(seen[seen.length - 1]).toBe('left a/');
            expect(seen).toContain('change a/');
        });

        it('wait for every move out of the same storage, whatever its batch', async () => {
            const second = new Subject<any>();
            s3Service.copy.mockImplementation((_sd: any, obj: any) => obj.key === 'b/y.txt' ? second : movedTo(obj));

            const first = svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'move'));
            const other = svc.copyMove({ ...descriptorFor(fileItem('b/y.txt'), 'target/', 'move'), batchId: 'another' });
            await first;
            expect(left, 'while the other move runs').toEqual([]);

            second.next({ moved: true, destinationObject: { bucket: 'b', key: 'target/y.txt', size: 1, lastModified: 'x' } });
            second.complete();
            await other;

            expect(left.length).toBe(1);
            expect([...left[0].folderIds].sort()).toEqual(['a/', 'b/']);
        });

        it('do not wait for a move out of another storage', async () => {
            const elsewhere = new Subject<any>();
            s3Service.copy.mockImplementation((sd: any, obj: any) => sd.rootId === 'other-bucket' ? elsewhere : movedTo(obj));

            void svc.copyMove({ ...descriptorFor(fileItem('c/z.txt'), 'target/', 'move'),
                sourceStorageDescriptor: otherBucket, destinationStorageDescriptor: otherBucket, batchId: 'another' });
            await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'move'));

            expect(left.length).toBe(1);
            expect(left[0].storage.rootId).toBe('bucket');
            expect(left[0].folderIds).toEqual(['a/']);
        });
    });

    it('publishes no source-side change for a copy', async () => {
        s3Service.copy.mockReturnValue(of({ moved: false,
            destinationObject: { bucket: 'b', key: 'target/x.txt', size: 1, lastModified: 'x' } } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));

        await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'copy'));

        expect(changes).toEqual([expect.objectContaining({ parentId: 'target/', entryIsFolder: false })]);
    });

    it('also names the folder each object of a folder copy landed in', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'photos/2024/p.jpg', bucket: 'b' }] } as any));
        s3Service.copy.mockReturnValue(of({ moved: false,
            destinationObject: { bucket: 'b', key: 'target/photos/2024/p.jpg', size: 1, lastModified: 'x' } } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));

        await svc.copyMove(descriptorFor(folderItem('photos/'), 'target/', 'copy'));

        expect(changes).toEqual([
            expect.objectContaining({ parentId: 'target/', entryIsFolder: true }),
            expect.objectContaining({ parentId: 'target/photos/2024/', entryIsFolder: false }),
        ]);
        expect(changes[1].entry.row).toEqual(expect.objectContaining({
            id: 'target/photos/2024/p.jpg', isFolder: false,
        }));
    });

    it('names a copied folder marker as a folder, not a file', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'photos/empty/', bucket: 'b' }] } as any));
        s3Service.copy.mockReturnValue(of({ moved: false,
            destinationObject: { bucket: 'b', key: 'target/photos/empty/', size: 0, lastModified: 'x' } } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));

        await svc.copyMove(descriptorFor(folderItem('photos/'), 'target/', 'copy'));

        expect(changes[1]).toEqual(expect.objectContaining({
            parentId: 'target/photos/', entryIsFolder: true,
        }));
        expect(changes[1].entry.row).toEqual(expect.objectContaining({
            id: 'target/photos/empty/', name: 'empty', isFolder: true,
        }));
    });

    it('publishes nothing for a skipped transfer', async () => {
        s3Service.copy.mockReturnValue(of({ skipped: true } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));

        await svc.copyMove(descriptorFor(fileItem('a/x.txt'), 'target/', 'copy'));

        expect(changes).toEqual([]);
    });
});

describe('FileCopyMoveService — rename', () => {
    let s3Service: MockedObject<Connector>;
    let analyticsService: MockedObject<AnalyticsService>;
    let appMessages: MockedObject<AppMessagesService>;
    let confirmationService: MockedObject<ConfirmationService>;
    let svc: FileCopyMoveService;

    const sd: any = { connectionId: 'cid-1', rootId: 'bucket' };
    const oldFile: ExplorerItem = { id: 'a/old.txt', parentId: 'a/', displayPath: 'a/old.txt',
        name: 'old.txt', isFolder: false, extension: 'txt' };
    const oldFolder: ExplorerItem = { id: 'a/old/', parentId: 'a/', displayPath: 'a/old/',
        name: 'old', isFolder: true, extension: '' };

    function renameOf(item: ExplorerItem, targetName: string): any {
        return {
            sourceStorageDescriptor: sd,
            destinationStorageDescriptor: sd,
            destinationPrefix: item.parentId,
            batchId: 'rename-batch',
            copyMoveItemsHandle: { action: 'move', sourceItem: item },
            targetName,
            rename: true,
        };
    }

    beforeEach(() => {
        ({ s3Service, analyticsService, appMessages, confirmationService, svc } = buildService());
        s3Service.copy.mockReturnValue(of({ moved: true,
            destinationObject: { bucket: 'bucket', key: 'a/new.txt', size: 1, lastModified: '' } } as any));
    });

    it('moves a file to its new name in the folder it sits in', async () => {
        const ok = await svc.copyMove(renameOf(oldFile, 'new.txt'));

        expect(ok).toBe(true);
        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'a/new.txt', true, sd, expect.any(Function));
    });

    it('moves every object under a folder, its marker included, under the new name', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [
                object('a/old/'), object('a/old/x.txt'), object('a/old/sub/y.txt'),
            ] } as any));

        await svc.copyMove(renameOf(oldFolder, 'new'));

        expect(vi.mocked(s3Service.copy).mock.calls.map(args => args[3]))
            .toEqual(['a/new/', 'a/new/x.txt', 'a/new/sub/y.txt']);
    });

    it('names the destination folder row after the new name', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/old/x.txt')] } as any));
        const changes: ExplorerChange[] = [];
        svc.changes$.subscribe(c => changes.push(c));

        await svc.copyMove(renameOf(oldFolder, 'new'));

        expect(changes[0].parentId).toBe('a/');
        expect(changes[0].entry!.row.id).toBe('a/new/');
        expect(changes[0].entry!.row.name).toBe('new');
    });

    it('records no copy for a rename', async () => {
        await svc.copyMove(renameOf(oldFile, 'new.txt'));

        expect(analyticsService.trackFileCopyMove).not.toHaveBeenCalled();
    });

    it('names a failed folder listing a failed rename', async () => {
        s3Service.listPaged.mockReturnValue(throwError(() => new Error('Access Denied')));

        await svc.copyMove(renameOf(oldFolder, 'new'));

        expect(appMessages.showError).toHaveBeenCalledWith(expect.any(Error), 'Rename failed');
    });

    it('counts a stopped rename as renamed', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/old/x.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));
        const done = svc.copyMove(renameOf(oldFolder, 'new'));
        (svc as any).progressDialogReference = { close: vi.fn(), onClose: new Subject() };

        svc.requestClose();
        vi.mocked(confirmationService.confirm).mock.lastCall[0].accept!();
        await done;

        expect(appMessages.showInfo).toHaveBeenCalledWith('Transfer stopped — 0 of 1 objects renamed');
    });
});

describe('FileCopyMoveService — search-cache invalidation', () => {
    let s3Service: MockedObject<Connector>;
    let bucketSearch: MockedObject<BucketSearchService>;
    let svc: FileCopyMoveService;

    const source: any = { connectionId: 'cid-1', rootId: 'src-bucket' };
    const destination: any = { connectionId: 'cid-1', rootId: 'dst-bucket' };

    function fileItem(key: string): ExplorerItem {
        return { id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop()!, isFolder: false, extension: '' };
    }

    function crossBucket(item: ExplorerItem, destinationPrefix: string, action: 'move' | 'copy' = 'copy'): any {
        return {
            sourceStorageDescriptor: source,
            destinationStorageDescriptor: destination,
            destinationPrefix,
            batchId: 'test-batch',
            copyMoveItemsHandle: { action, sourceItem: item },
        };
    }

    beforeEach(() => {
        ({ s3Service, bucketSearch, svc } = buildService());
    });

    it('invalidates both ends of a move, in their own buckets', () => {
        s3Service.copy.mockReturnValue(of({ moved: true,
            destinationObject: { bucket: 'dst-bucket', key: 'target/x.txt', size: 1, lastModified: 'x' } } as any));
        // Different buckets at each end: a single invalidate cannot satisfy both
        // assertions, which the same-bucket fixture this replaced could.
        void svc.copyMove(crossBucket(fileItem('a/x.txt'), 'target/', 'move'));

        expect(bucketSearch.invalidate).toHaveBeenCalledWith('cid-1', 'src-bucket');
        expect(bucketSearch.invalidate).toHaveBeenCalledWith('cid-1', 'dst-bucket');
    });

    it('invalidates only the destination for a copy', () => {
        s3Service.copy.mockReturnValue(of({ moved: false,
            destinationObject: { bucket: 'dst-bucket', key: 'target/x.txt', size: 1, lastModified: 'x' } } as any));
        void svc.copyMove(crossBucket(fileItem('a/x.txt'), 'target/'));

        expect(bucketSearch.invalidate).toHaveBeenCalledWith('cid-1', 'dst-bucket');
        expect(bucketSearch.invalidate).not.toHaveBeenCalledWith('cid-1', 'src-bucket');
    });
});

describe('FileCopyMoveService — per-dispatch outcome', () => {
    let s3Service: MockedObject<Connector>;
    let appMessages: MockedObject<AppMessagesService>;
    let svc: FileCopyMoveService;
    let progress: TransferProgressData;
    let dialog: MockedObject<DialogService>;

    const fileDescriptor = (key = 'file.txt'): any => ({
        sourceStorageDescriptor: { connectionId: 'cid-1', rootId: 'src-bucket' },
        destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: key, parentId: parentOf(key), displayPath: key,
                name: key, isFolder: false, extension: 'txt' },
        },
        destinationPrefix: '',
        batchId: 'test-batch',
    });

    beforeEach(() => {
        ({ s3Service, appMessages, progress, dialog, svc } = buildService());
    });

    it('resolves true when the object transfers', async () => {
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        expect(await svc.copyMove(fileDescriptor())).toBe(true);
    });

    // Nothing was written, so there is nothing to retry.
    it('resolves true when the transfer is skipped', async () => {
        s3Service.copy.mockReturnValue(of({ skipped: true } as any));

        expect(await svc.copyMove(fileDescriptor())).toBe(true);
    });

    it('resolves false when copyObject errors', async () => {
        s3Service.copy.mockReturnValue(throwError(() => new Error('nope')));

        expect(await svc.copyMove(fileDescriptor())).toBe(false);
    });

    // No production target does this, but a promise that never settles would wedge
    // the paste that awaits it.
    it('resolves false when copyObject completes without emitting', async () => {
        s3Service.copy.mockReturnValue(EMPTY);

        expect(await svc.copyMove(fileDescriptor())).toBe(false);
    });

    // The panel is the surface for a failed object, so there is no per-object toast --
    // unless the panel never opened, when the toast is the only surface left.
    it('toasts a failed object when the panel could not open', async () => {
        dialog.open.mockImplementation(() => {
            throw new Error('no dialog');
        });
        s3Service.copy.mockReturnValue(throwError(() => new Error('nope')));

        await svc.copyMove(fileDescriptor());

        expect(appMessages.showError).toHaveBeenCalledWith(expect.anything(), 'Copy/move failed');
    });

    // Closing the panel resets the rows while the batch keeps running, and a later
    // dispatch reopens it -- so a panel existing does not mean this failure is visible.
    it('toasts a failed object whose row was reset away', async () => {
        const gate = new Subject<any>();
        s3Service.copy.mockReturnValue(gate);
        const pending = svc.copyMove(fileDescriptor());
        progress.reset();

        gate.error(new Error('nope'));
        await pending;

        expect(appMessages.showError).toHaveBeenCalledWith(expect.anything(), 'Copy/move failed');
    });

    // Nothing else pins this: delete the panel check and the whole suite stays green.
    it('stays quiet about a failed object while the panel is showing it', async () => {
        s3Service.copy.mockReturnValue(throwError(() => new Error('nope')));

        await svc.copyMove(fileDescriptor());

        expect(appMessages.showError).not.toHaveBeenCalled();
    });

    it('resolves false when the listing errors', async () => {
        s3Service.listPaged.mockReturnValue(throwError(() => new Error('list failed')));

        expect(await svc.copyMove(folderDescriptor())).toBe(false);
        expect(s3Service.copy).not.toHaveBeenCalled();
        // The per-object toast went when the panel took over; this one is per folder and
        // stays, and nothing else asserts it.
        expect(appMessages.showError).toHaveBeenCalledWith(expect.anything(), 'Copy/move failed');
    });

    it('resolves false on a refusal, without dispatching', async () => {
        const descriptor = fileDescriptor();
        descriptor.destinationStorageDescriptor = descriptor.sourceStorageDescriptor;

        expect(await svc.copyMove(descriptor)).toBe(false);
        expect(appMessages.showWarn).toHaveBeenCalled();
        expect(s3Service.copy).not.toHaveBeenCalled();
    });

    it('surfaces an ancestors failure and starts nothing', async () => {
        const descriptor = folderDescriptor();
        descriptor.destinationStorageDescriptor = descriptor.sourceStorageDescriptor;
        descriptor.destinationPrefix = 'b/';
        s3Service.ancestors.mockReturnValue(throwError(() => new Error('boom')));

        const ok = await svc.copyMove(descriptor);

        expect(ok).toBe(false);
        expect(appMessages.showError).toHaveBeenCalled();
        expect(progress.foldersProgress.length).toBe(0);
        expect(progress.filesProgress.length).toBe(0);
        expect(s3Service.copy).not.toHaveBeenCalled();
    });

    // Held open per object, so the last one really does wait in mergeMap's buffer: with a
    // synchronous copyObject the queue never fills and the buffered path is never taken.
    // Sized off the lane's constant, or raising it would leave the test exercising nothing queued.
    it('waits for every object a folder expands into, including a queued one', async () => {
        const queued = SMALL_OBJECT_COPY_CONCURRENCY;
        const gates = Array.from({ length: queued + 1 }, () => new Subject<any>());
        s3Service.listPaged.mockReturnValue(of({
            files: gates.map((_, i) => object(`a/${i}.txt`)),
        } as any));
        let dispatched = 0;
        s3Service.copy.mockImplementation(() => gates[dispatched++]);

        let settled = false;
        const outcome = svc.copyMove(folderDescriptor()).then(ok => {
            settled = true;
            return ok;
        });
        expect(dispatched).toBe(queued);

        gates.slice(0, queued).forEach(gate => {
            gate.next({ key: 'x' });
            gate.complete();
        });
        expect(dispatched).toBe(queued + 1);

        // Several flushes: a wrongly early Promise.all takes a few ticks to reach .then,
        // so one would pass against the very mutant this guards.
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(settled).toBe(false);

        gates[queued].next({ key: 'x' });
        gates[queued].complete();
        expect(await outcome).toBe(true);
    });

    it('resolves false when one object among several fails', async () => {
        s3Service.listPaged.mockReturnValue(of({
            files: [object('a/1.txt'), object('a/2.txt'), object('a/3.txt')],
        } as any));
        let call = 0;
        s3Service.copy.mockImplementation(() => ++call === 2 ? throwError(() => new Error('nope')) : of({ key: 'x' } as any));

        expect(await svc.copyMove(folderDescriptor())).toBe(false);
    });

    it('does not settle until an in-flight object reports', async () => {
        const inFlight = new Subject<any>();
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(inFlight);

        let settled = false;
        const outcome = svc.copyMove(folderDescriptor()).then(ok => {
            settled = true;
            return ok;
        });
        await Promise.resolve();
        expect(settled).toBe(false);

        inFlight.next({ key: 'a/1.txt' });
        inFlight.complete();
        expect(await outcome).toBe(true);
    });

    // The listing fails after handing over an object; that object still has to report.
    it('waits for objects already enqueued when the listing then errors', async () => {
        const inFlight = new Subject<any>();
        s3Service.listPaged.mockReturnValue(concat(of({ files: [object('a/1.txt')] } as any), throwError(() => new Error('list died'))));
        s3Service.copy.mockReturnValue(inFlight);

        let settled = false;
        const outcome = svc.copyMove(folderDescriptor()).then(ok => {
            settled = true;
            return ok;
        });
        await Promise.resolve();
        expect(settled).toBe(false);

        inFlight.next({ key: 'a/1.txt' });
        inFlight.complete();
        expect(await outcome).toBe(false);
    });

    // getFileNameFromPath throws on an empty key. Before the defer wrapper that threw
    // inside the mergeMap projection, killing the queue for the rest of the session.
    it('survives a transfer that throws while being built', async () => {
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        expect(await svc.copyMove(fileDescriptor(''))).toBe(false);
        expect(await svc.copyMove(fileDescriptor())).toBe(true);
    });
});

describe('FileCopyMoveService — progress emission', () => {
    let s3Service: MockedObject<Connector>;
    let progress: TransferProgressData;
    let svc: FileCopyMoveService;
    let dialog: MockedObject<DialogService>;
    let layout: MockedObject<LayoutService>;

    const fileDescriptor = (key = 'file.txt'): any => ({
        sourceStorageDescriptor: { connectionId: 'cid-1', rootId: 'src-bucket' },
        destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: key, parentId: parentOf(key), displayPath: key,
                name: key, isFolder: false, extension: 'txt' },
        },
        destinationPrefix: '',
        batchId: 'test-batch',
    });

    beforeEach(() => {
        ({ s3Service, progress, dialog, layout, svc } = buildService());
    });

    // 'bottom-center' is not a PrimeNG position: an unmatched value leaves the mask
    // centred on both axes, so the panel floats mid-screen on a phone.
    it('docks the panel at the bottom on mobile', () => {
        layout.isMobile.mockReturnValue(true);
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        void svc.copyMove(fileDescriptor());

        expect(vi.mocked(dialog.open).mock.lastCall[1].position).toBe('bottom');
    });

    // A paste started from the keyboard must leave focus on the list.
    it('opens the panel without taking focus', () => {
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        void svc.copyMove(fileDescriptor());

        expect(vi.mocked(dialog.open).mock.lastCall[1].focusOnShow).toBe(false);
    });

    it('adds one row to filesProgress for a file descriptor', () => {
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        void svc.copyMove(fileDescriptor());

        expect(progress.filesProgress.length).toBe(1);
        expect(progress.foldersProgress.length).toBe(0);
    });

    it('adds one row to foldersProgress for a folder descriptor', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [] } as any));

        void svc.copyMove(folderDescriptor());

        expect(progress.foldersProgress.length).toBe(1);
        expect(progress.filesProgress.length).toBe(0);
    });

    it('adds no row at all for a refused descriptor', () => {
        const descriptor = fileDescriptor();
        descriptor.destinationStorageDescriptor = descriptor.sourceStorageDescriptor;

        void svc.copyMove(descriptor);

        expect(progress.filesProgress.length).toBe(0);
        expect(progress.foldersProgress.length).toBe(0);
    });

    it('turns each listed object into a child row and marks the folder listed once listing completes', () => {
        s3Service.listPaged.mockReturnValue(of({
            files: [object('a/1.txt'), object('a/2.txt')],
        } as any));
        s3Service.copy.mockReturnValue(of({ key: 'x' } as any));

        void svc.copyMove(folderDescriptor());

        const folder = progress.foldersProgress[0];
        expect(folder.children.length).toBe(2);
        expect(folder.listed).toBe(true);
    });

    it('marks the folder listed and hasFailures when the listing errors', () => {
        s3Service.listPaged.mockReturnValue(throwError(() => new Error('list failed')));

        void svc.copyMove(folderDescriptor());

        const folder = progress.foldersProgress[0];
        expect(folder.listed).toBe(true);
        expect(folder.hasFailures).toBe(true);
    });

    // Characterisation, not a guard: dropping the isFolder checks keeps this green,
    // because the model routes a stray listing event to the file row and ignores it.
    it('produces no folder row and no children for a loose file descriptor', () => {
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        void svc.copyMove(fileDescriptor());

        expect(progress.foldersProgress.length).toBe(0);
        expect(progress.filesProgress.length).toBe(1);
        expect(progress.filesProgress[0].complete).toBe(true);
    });

    // Modeled on 'waits for every object a folder expands into, including a queued one'.
    it('marks started only once a job leaves the queue', () => {
        const queued = SMALL_OBJECT_COPY_CONCURRENCY;
        const gates = Array.from({ length: queued + 1 }, () => new Subject<any>());
        s3Service.listPaged.mockReturnValue(of({
            files: gates.map((_, i) => object(`a/${i}.txt`)),
        } as any));
        let dispatched = 0;
        s3Service.copy.mockImplementation(() => gates[dispatched++]);

        void svc.copyMove(folderDescriptor());

        const folder = progress.foldersProgress[0];
        expect(folder.children.length).toBe(queued + 1);
        expect(folder.children.filter(c => c.started).length).toBe(SMALL_OBJECT_COPY_CONCURRENCY);
    });

    it('marks a successful transfer complete and a failing one failed with its reason', () => {
        s3Service.listPaged.mockReturnValue(of({
            files: [object('a/1.txt'), object('a/2.txt')],
        } as any));
        let call = 0;
        s3Service.copy.mockImplementation(() => ++call === 1 ? of({ key: 'a/1.txt' } as any) : throwError(() => ({ message: 'Access Denied' })));

        void svc.copyMove(folderDescriptor());

        const folder = progress.foldersProgress[0];
        const ok = folder.children.find(c => c.identity === 'a/1.txt')!;
        const bad = folder.children.find(c => c.identity === 'a/2.txt')!;
        expect(ok.complete).toBe(true);
        expect(bad.failed).toBe(true);
        expect(bad.errorMessage).toContain('Access Denied');
    });
});

describe('FileCopyMoveService — retry', () => {
    let s3Service: MockedObject<Connector>;
    let progress: TransferProgressData;
    let svc: FileCopyMoveService;

    beforeEach(() => {
        ({ s3Service, progress, svc } = buildService());
    });

    it('re-enqueues a retried row without listing again', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        let call = 0;
        s3Service.copy.mockImplementation(() => ++call === 1 ? throwError(() => new Error('nope')) : of({ key: 'a/1.txt' } as any));

        await svc.copyMove(folderDescriptor());
        progress.retryAllFailed();

        expect(s3Service.listPaged).toHaveBeenCalledTimes(1);
        expect(s3Service.copy).toHaveBeenCalledTimes(2);
    });

    it('drives started then completed on the retried row', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        let call = 0;
        s3Service.copy.mockImplementation(() => ++call === 1 ? throwError(() => new Error('nope')) : of({ key: 'a/1.txt' } as any));

        await svc.copyMove(folderDescriptor());
        const row = progress.foldersProgress[0].children[0];
        expect(row.failed).toBe(true);

        progress.retryAllFailed();

        expect(row.started).toBe(true);
        expect(row.complete).toBe(true);
        expect(row.failed).toBe(false);
    });
});

describe('FileCopyMoveService — cancel', () => {
    let s3Service: MockedObject<Connector>;
    let progress: TransferProgressData;
    let appMessages: MockedObject<AppMessagesService>;
    let confirmationService: MockedObject<ConfirmationService>;
    let svc: FileCopyMoveService;

    beforeEach(() => {
        ({ s3Service, progress, appMessages, confirmationService, svc } = buildService());
    });

    // The whole point: mergeMap only runs finalize for jobs it has DEQUEUED, so
    // settling through Promise.all(jobs) hangs on the buffered remainder and wedges
    // the clipboard's in-flight marker for the rest of the session.
    it('settles the promise when a cancel drops jobs still buffered in the queue', async () => {
        const many = Array.from({ length: SMALL_OBJECT_COPY_CONCURRENCY + 5 }, (_, i) => object(`a/f${i}.txt`));
        s3Service.listPaged.mockReturnValue(of({ files: many } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { })); // never settles

        const done = svc.copyMove(folderDescriptor());
        svc.cancelTransfers();

        await expect(done).resolves.toEqual(false);
    });

    // The only cancel test whose copy stub has a teardown; the rest cannot see unsubscription.
    it('tears down the copies that were already running', async () => {
        const many = Array.from({ length: SMALL_OBJECT_COPY_CONCURRENCY + 5 }, (_, i) => object(`a/f${i}.txt`));
        s3Service.listPaged.mockReturnValue(of({ files: many } as any));
        const torndown = vi.fn();
        s3Service.copy.mockReturnValue(new Observable(() => torndown));

        const done = svc.copyMove(folderDescriptor());
        expect(s3Service.copy).toHaveBeenCalledTimes(SMALL_OBJECT_COPY_CONCURRENCY);

        svc.cancelTransfers();
        await done;

        expect(torndown).toHaveBeenCalledTimes(SMALL_OBJECT_COPY_CONCURRENCY);
    });

    it('settles the promise for a listing cancelled before its first object', async () => {
        s3Service.listPaged.mockReturnValue(new Observable(() => { }));

        const done = svc.copyMove(folderDescriptor());
        svc.cancelTransfers();

        await expect(done).resolves.toEqual(false);
    });

    it('marks no row failed when a transfer is cancelled', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));

        const done = svc.copyMove(folderDescriptor());
        // Captured BEFORE the cancel: cancelTransfers() empties the model, and an
        // assertion over the emptied arrays would hold for any implementation.
        const rows = progress.foldersProgress.flatMap(f => f.children);
        expect(rows.length).toBeGreaterThan(0);

        svc.cancelTransfers();
        await done;

        expect(rows.some(row => row.failed)).toBe(false);
    });

    it('still runs a transfer enqueued after a cancel', async () => {
        svc.cancelTransfers();
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        await svc.copyMove(minimalDescriptor);

        expect(s3Service.copy).toHaveBeenCalledTimes(1);
    });

    it('leaves no live batch behind once a loose file settles', async () => {
        s3Service.copy.mockReturnValue(of({ key: 'file.txt' } as any));

        await svc.copyMove(minimalDescriptor);

        expect((svc as any).liveListings.size).toBe(0);
    });

    it('keeps the batch registered while its copies are still running', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));

        void svc.copyMove(folderDescriptor());
        await Promise.resolve();

        // The listing completed synchronously; the batch must NOT have been released,
        // or a later cancel would find nothing to abandon.
        expect((svc as any).liveListings.size).toBe(1);
    });

    it('clears the model outright, so no cancelled row survives the close', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));

        const done = svc.copyMove(folderDescriptor());
        svc.cancelTransfers();
        await done;

        expect(progress.foldersProgress.length).toBe(0);
        expect(progress.filesProgress.length).toBe(0);
    });

    it('closes without prompting when nothing is pending', () => {
        const ref = { close: vi.fn(), onClose: new Subject() };
        (svc as any).progressDialogReference = ref;

        svc.requestClose();

        expect(confirmationService.confirm).not.toHaveBeenCalled();
        expect(ref.close).toHaveBeenCalled();
    });

    it('asks before stopping a running folder delete, and keeps the panel open to show where it stopped', () => {
        const stop = vi.fn();
        svc.trackDeletion('old', stop);
        const ref = { close: vi.fn(), onClose: new Subject() };
        (svc as any).progressDialogReference = ref;

        svc.requestClose();
        const prompt = vi.mocked(confirmationService.confirm).mock.lastCall[0];
        expect(prompt.header).toBe('Stop deleting?');
        expect(stop).not.toHaveBeenCalled();
        prompt.accept!();

        expect(stop).toHaveBeenCalledTimes(1);
        expect(ref.close).not.toHaveBeenCalled();
    });

    it('leaves a running folder delete running, and in the panel, when the transfers stop', () => {
        const stop = vi.fn();
        svc.trackDeletion('old', stop);

        svc.cancelTransfers();

        expect(stop).not.toHaveBeenCalled();
        expect(progress.deletions.map(row => row.name)).toEqual(['old']);
    });

    it('prompts instead of closing while a transfer is pending', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));
        const ref = { close: vi.fn(), onClose: new Subject() };
        void svc.copyMove(folderDescriptor());
        (svc as any).progressDialogReference = ref;

        svc.requestClose();

        expect(confirmationService.confirm).toHaveBeenCalled();
        expect(ref.close).not.toHaveBeenCalled();
    });

    it('cancels, closes and reports the count when the prompt is accepted', async () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));
        const ref = { close: vi.fn(), onClose: new Subject() };
        const done = svc.copyMove(folderDescriptor());
        (svc as any).progressDialogReference = ref;

        svc.requestClose();
        vi.mocked(confirmationService.confirm).mock.lastCall[0].accept!();
        await done;

        expect(ref.close).toHaveBeenCalled();
        // "0 of 1", not "0 of 0": pins that the counts are read BEFORE the model is cleared.
        expect(appMessages.showInfo).toHaveBeenCalledWith(expect.stringMatching(/Transfer stopped — 0 of 1/));
    });

    // "1 of 3", not "2 of 3": the refused object settled, but it was not copied.
    it('reports only what was copied when the batch had a failure', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [
                object('a/1.txt'), object('a/2.txt'), object('a/3.txt'),
            ] } as any));
        s3Service.copy.mockReturnValueOnce(of({ key: 'a/1.txt' } as any)).mockReturnValueOnce(throwError(() => new Error('Access Denied'))).mockReturnValueOnce(new Observable(() => { }));
        const ref = { close: vi.fn(), onClose: new Subject() };
        void svc.copyMove(folderDescriptor());
        (svc as any).progressDialogReference = ref;

        svc.requestClose();
        vi.mocked(confirmationService.confirm).mock.lastCall[0].accept!();

        expect(appMessages.showInfo).toHaveBeenCalledWith(expect.stringMatching(/Transfer stopped — 1 of 3 objects copied$/));
    });

    it('words the stop prompt for renames when the panel only renames', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));
        void svc.copyMove(folderDescriptor());
        (svc as any).progressDialogReference = { close: vi.fn(), onClose: new Subject() };
        vi.spyOn((svc as any).transferProgress, 'onlyRenames').mockReturnValue(true);

        svc.requestClose();

        expect(vi.mocked(confirmationService.confirm).mock.lastCall[0].message)
            .toContain('Objects already renamed stay in place.');
    });

    it('words the stop prompt for copies otherwise', () => {
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));
        void svc.copyMove(folderDescriptor());
        (svc as any).progressDialogReference = { close: vi.fn(), onClose: new Subject() };

        svc.requestClose();

        expect(vi.mocked(confirmationService.confirm).mock.lastCall[0].message)
            .toContain('Objects already copied stay in place.');
    });

    it('names no total while a folder is still enumerating', () => {
        // Emits one object and never completes: a listing still in flight.
        s3Service.listPaged.mockReturnValue(new Observable<any>(observer => {
            observer.next({ files: [object('a/1.txt')] });
        }));
        s3Service.copy.mockReturnValue(new Observable(() => { }));
        const ref = { close: vi.fn(), onClose: new Subject() };
        void svc.copyMove(folderDescriptor());
        (svc as any).progressDialogReference = ref;

        svc.requestClose();
        vi.mocked(confirmationService.confirm).mock.lastCall[0].accept!();

        expect(appMessages.showInfo).toHaveBeenCalledWith(expect.stringMatching(/Transfer stopped — 0 of 1 objects copied so far/));
    });
});

describe('FileCopyMoveService — transfer between two different connectors', () => {

    const driveScope = { connectionId: 'drive:a@b.c', connector: 'drive', rootId: 'folder1' };

    const driveDescriptor = (action: 'copy' | 'move' = 'copy'): any => ({
        sourceStorageDescriptor: { connectionId: 'cid-1', rootId: 'src-bucket' },
        destinationStorageDescriptor: driveScope,
        copyMoveItemsHandle: {
            action,
            sourceItem: { id: 'file.txt', parentId: parentOf('file.txt'), displayPath: 'file.txt', name: 'file.txt', isFolder: false, extension: 'txt' },
        },
        destinationPrefix: '',
        batchId: 'test-batch',
    });

    function withDrive() {
        const drive = fakeConnector();
        drive.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));
        const parts = buildService({ drive });
        parts.s3Service.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        return { drive, ...parts };
    }

    it('moves the bytes through the browser rather than asking the source to copy', async () => {
        const { drive, s3Service, svc } = withDrive();

        await svc.copyMove(driveDescriptor());

        expect(s3Service.downloadStream).toHaveBeenCalled();
        expect(drive.upload).toHaveBeenCalled();
        // The source connector cannot write to Drive, so asking it to would be the bug.
        expect(s3Service.copy).not.toHaveBeenCalled();
    });

    // A source that cannot give its bytes, such as an LFS pointer whose object GitHub lost:
    // the row says why, and nothing is written.
    it('fails the row with the source\'s reason when the source cannot be read', async () => {
        const { drive, s3Service, svc, progress } = withDrive();
        s3Service.downloadStream.mockReturnValue(throwError(() => new Error("GitHub does not have the contents of 'file.txt'.")));

        await svc.copyMove(driveDescriptor());

        expect(progress.filesProgress[0].failed).toBe(true);
        expect(progress.filesProgress[0].errorMessage).toContain('does not have the contents');
        expect(drive.upload).not.toHaveBeenCalled();
    });

    /** A body that arrives over `chunks` separate turns, the way a network body does. */
    function bodyOf(chunks: number): ReadableStream<Uint8Array> {
        let sent = 0;
        return new ReadableStream<Uint8Array>({
            pull: controller => sent++ < chunks
                ? controller.enqueue(new Uint8Array(64))
                : controller.close(),
        });
    }

    // The queue runs outside the zone and asks the source from there: a connector that needs the
    // zone for a sign-in (Drive) enters it itself, and the rest read without a pass per object.
    it('asks the source for its bytes, and the destination to write them, from the queue outside the zone', async () => {
        const { drive, s3Service, svc, zone } = withDrive();
        const asked: string[] = [];
        s3Service.downloadStream.mockImplementation(() => {
            asked.push(`read:${NgZone.isInAngularZone()}`);
            return of(new Blob(['hello']).stream());
        });
        drive.upload.mockImplementation(() => {
            asked.push(`write:${NgZone.isInAngularZone()}`);
            return of({ status: 'completed', uploadingFile: null } as any);
        });

        await zone.run(() => svc.copyMove(driveDescriptor()));

        expect(asked).toEqual(['read:false', 'write:false']);
    });

    // The relay reads its source chunk by chunk, and Zone.js answers every chunk with a
    // whole-application change detection pass -- thousands per object, each one walking
    // every pane and row on screen.
    it('reads the source without a change detection pass per chunk', async () => {
        const ticksFor = async (chunks: number) => {
            const { s3Service, svc, zone } = withDrive();
            s3Service.downloadStream.mockReturnValue(of(bodyOf(chunks)));
            let ticks = 0;
            const counting = zone.onMicrotaskEmpty.subscribe(() => ticks++);
            await zone.run(() => svc.copyMove(driveDescriptor()));
            counting.unsubscribe();
            return ticks;
        };

        expect(await ticksFor(64)).toBe(await ticksFor(8));
    });

    // Each byte crosses the browser twice, so reading the source fills the first half of the
    // row's bar and writing the destination the second. Before, the row sat at nothing
    // until the whole object had landed.
    it('reports the bytes it reads and the bytes it writes on the object\'s row', async () => {
        const { drive, s3Service, svc, progress } = withDrive();
        s3Service.downloadStream.mockReturnValue(of(new Blob(['abcd']).stream()));
        drive.upload.mockImplementation((_scope: any, _file: any, onProgress: (loaded: number, total: number) => void) => {
            onProgress(2, 4);
            onProgress(4, 4);
            return of({ status: 'completed', uploadingFile: null } as any);
        });
        const readings: number[] = [];
        const record = progress.objectProgress.bind(progress);
        vi.spyOn(progress, 'objectProgress').mockImplementation((d: any, key: string, loaded: number) => {
            readings.push(loaded);
            record(d, key, loaded);
        });

        await svc.copyMove(driveDescriptor());

        // 0 first, before the source answers, so the row shows its bar from the start.
        expect(readings).toEqual([0, 2, 3, 4]);
        expect(progress.objectProgress).toHaveBeenCalledWith(expect.anything(), 'file.txt', 4);
    });

    it('hands the destination a file named after the destination key', async () => {
        const { drive, svc } = withDrive();

        await svc.copyMove(driveDescriptor());

        const uploaded = vi.mocked(drive.upload).mock.lastCall[1] as any;
        expect(uploaded.fileHandle.file.name).toBe('file.txt');
        expect(uploaded.parentId).toBe('folder1');
    });

    // runTransfer feeds destinationObject to fileEntry, which dereferences its key.
    it('reports a destination object the change feed can render', async () => {
        const { svc } = withDrive();
        const results: any[] = [];
        svc.result$.subscribe(r => results.push(r));

        await svc.copyMove(driveDescriptor());

        expect(results.length).toBe(1);
        expect(results[0].destinationObject.key).toBe('file.txt');
        expect(results[0].moved).toBe(false);
    });

    // A Git LFS file lists as the ~130-byte pointer the repository holds, so reporting
    // the size the listing gave would land a copied 12 GB file showing 130 bytes.
    it('reports the size of the bytes it transferred, not the size it was told', async () => {
        const { svc } = withDrive();
        const results: any[] = [];
        svc.result$.subscribe(r => results.push(r));
        const descriptor = driveDescriptor();
        descriptor.copyMoveItemsHandle.sourceItem.size = 130;

        await svc.copyMove(descriptor);

        expect(results[0].destinationObject.size).toBe('hello'.length);
    });

    // The queue runs a bounded number at a time, so a relay that never finishes holds
    // its slot and the transfer after it never starts.
    it('releases its place in the queue even if the source stream never completes', async () => {
        const { s3Service, svc } = withDrive();
        s3Service.downloadStream.mockReturnValue(new Observable<ReadableStream>(subscriber => {
            subscriber.next(new Blob(['hello']).stream());
        }));
        const results: any[] = [];
        svc.result$.subscribe(r => results.push(r));

        const jobs = [...Array(MAX_CONCURRENT_TRANSFERS + 1).keys()];
        await Promise.all(jobs.map(n => {
            const descriptor = driveDescriptor();
            descriptor.copyMoveItemsHandle.sourceItem.id = `file${n}.txt`;
            descriptor.copyMoveItemsHandle.sourceItem.name = `file${n}.txt`;
            descriptor.copyMoveItemsHandle.sourceItem.displayPath = `file${n}.txt`;
            return svc.copyMove(descriptor);
        }));

        expect(results.length).toBe(jobs.length);
    });

    it('still lets the connector copy when both ends share one', async () => {
        const { drive, s3Service, svc } = withDrive();
        s3Service.copy.mockReturnValue(of({ destinationObject: object('file.txt') } as any));

        await svc.copyMove(minimalDescriptor);

        expect(s3Service.copy).toHaveBeenCalled();
        expect(s3Service.downloadStream).not.toHaveBeenCalled();
        expect(drive.upload).not.toHaveBeenCalled();
    });

    // Response(stream).blob() cannot be interrupted, so cancelling used to leave the
    // source draining to EOF while the panel said the transfer had stopped.
    it('stops draining the source when the transfer is cancelled', async () => {
        let cancelled = false;
        const { drive, s3Service, svc } = withDrive();
        // Never enqueues, so the read is still pending when the cancel arrives.
        s3Service.downloadStream.mockReturnValue(of(new ReadableStream({
            cancel() { cancelled = true; },
        })));

        const settled = svc.copyMove(driveDescriptor());
        svc.cancelTransfers();
        await settled;

        expect(cancelled).toBe(true);
        expect(drive.upload).not.toHaveBeenCalled();
    });

    // clampCrossConnectionMove already downgrades this, so the relay never has to
    // decide whether to delete a source the destination cannot vouch for.
    it('carries out a move between connectors as a copy, leaving the source alone', async () => {
        const { drive, svc } = withDrive();
        const results: any[] = [];
        svc.result$.subscribe(r => results.push(r));

        await svc.copyMove(driveDescriptor('move'));

        expect(drive.upload).toHaveBeenCalled();
        expect(results[0].moved).toBe(false);
    });

    it('keeps building an S3 destination key from the source item name', async () => {
        const { s3Service, svc } = buildService();
        s3Service.copy.mockReturnValue(of({ destinationObject: object('x') } as any));

        await svc.copyMove({ ...minimalDescriptor, destinationPrefix: 'target' });

        expect(vi.mocked(s3Service.copy).mock.lastCall[3]).toBe('target/file.txt');
    });

    // A bucket-search row for a key ending in '/' is a file row whose name is ''. Building
    // a key from it would write to the destination folder itself.
    it('refuses a file item with no name', async () => {
        const { s3Service, svc } = buildService();
        const sourceItem = { id: 'a/b/', parentId: 'a/', displayPath: 'a/b/', name: '',
            isFolder: false, extension: '' };

        await svc.copyMove({ ...minimalDescriptor, destinationPrefix: 'target',
            copyMoveItemsHandle: { action: 'copy', sourceItem } });

        expect(s3Service.copy).not.toHaveBeenCalled();
    });

    // Drive ids have no last path segment, so a key built by splitting one would name
    // every imported object after the id.
    it('names the destination from the item name when the source id is opaque', async () => {
        const { drive, s3Service, svc } = withDrive();
        drive.downloadStream.mockReturnValue(of(new Blob(['hi']).stream()));
        s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));

        await svc.copyMove({
            sourceStorageDescriptor: { connectionId: 'drive:import', connector: 'drive', rootId: 'drive' },
            destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: '1lU7IT6z', parentId: 'drive', displayPath: 'notes.txt',
                    name: 'notes.txt', isFolder: false, extension: 'txt' },
            },
            destinationPrefix: 'reports',
            batchId: 'test-batch',
        } as any);

        expect(vi.mocked(s3Service.upload).mock.lastCall[1].key).toBe('reports/notes.txt');
    });
});

describe('FileCopyMoveService — a copy in parts, from This PC to S3', () => {
    const MIB = 1024 * 1024;
    const diskScope = { connectionId: 'this-pc', connector: 'disk', rootId: 'home' };
    const bucketScope = { connectionId: 'cid-1', rootId: 'dst-bucket' };

    const fileDescriptor = (name: string, size: number): any => ({
        sourceStorageDescriptor: diskScope,
        destinationStorageDescriptor: bucketScope,
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: `a/${name}`, parentId: 'a/', displayPath: `a/${name}`, name, isFolder: false, extension: 'bin', size },
        },
        destinationPrefix: 'in/',
        batchId: 'test-batch',
    });

    /** What the fake wire saw, in the order it saw it. */
    interface Wire {
        spans: { start: number; end: number; size: number }[];
        puts: PartRange[];
        completed: number[];
        reading: number;
        mostReading: number;
        readsStopped: number;
    }

    /**
     * This PC as the source (`readRange` alone), and S3 as the destination, whose `uploadParts` is
     * the real pipeline over a transport that answers on later turns, outside the zone, as the SDK's.
     * A part counts as held from the start of its read until its PUT has landed.
     */
    function inParts({ read, put }: {
        read?: (span: { start: number; end: number }) => Observable<Blob>;
        put?: () => Observable<CompletedPart> | undefined;
    } = {}) {
        const disk = fakeConnector();
        const parts = buildService({ disk } as any, [], 0);
        const wire: Wire = { spans: [], puts: [], completed: [], reading: 0, mostReading: 0, readsStopped: 0 };
        const { zone } = parts;
        disk.readRange = vi.fn((_scope: any, _id: string, span: { start: number; end: number }, size: number) => {
            wire.spans.push({ start: span.start, end: span.end, size });
            return (read?.(span) ?? answersLater(zone, () => new Blob(['x']))).pipe(
                tap({ subscribe: () => wire.mostReading = Math.max(wire.mostReading, ++wire.reading) }),
                finalize(() => wire.readsStopped++),
            );
        }) as any;
        const transport: MultipartTransport = {
            create: () => answersLater(zone, () => 'upload-1'),
            prepare: (_s, _k, _u, numbers) => of(numbers.map(partNumber => ({ partNumber, url: '' }))),
            put: (_s, _k, _u, part, _body, range) => {
                wire.puts.push(range);
                return (put?.() ?? answersLater(zone, () => ({ partNumber: part.partNumber, eTag: `e${part.partNumber}` })))
                    .pipe(finalize(() => wire.reading--));
            },
            complete: (scope, key, _u, done, size) => {
                wire.completed = done.map(part => part.partNumber);
                return answersLater(zone, () => ({ bucket: scope.rootId, key, size, lastModified: '' }));
            },
            abort: () => of(undefined),
        };
        const pipeline = new MultipartPipelineService(new InFlightUploadsService());
        parts.s3Service.uploadParts = vi.fn((scope: any, request: Omit<MultipartTransferRequest, 'scope'>) =>
            pipeline.run({ ...request, scope }, transport)) as any;
        return { ...parts, disk, wire };
    }

    it('moves the bytes in parts when the source reads spans and the destination writes parts', async () => {
        const { svc, disk, s3Service } = inParts();

        expect(await svc.copyMove(fileDescriptor('big.bin', 40 * MIB))).toBe(true);

        expect(s3Service.uploadParts).toHaveBeenCalledTimes(1);
        const [scope, request] = vi.mocked(s3Service.uploadParts).mock.lastCall as [any, MultipartTransferRequest];
        expect(scope).toEqual(bucketScope);
        expect(request).toEqual(expect.objectContaining({
            key: 'in/big.bin', size: 40 * MIB,
            partSize: RELAY_PART_BYTES, concurrency: RELAY_PART_CONCURRENCY,
        }));
        expect(vi.mocked(disk.readRange).mock.calls[0].slice(0, 2)).toEqual([diskScope, 'a/big.bin']);
        // Nothing read or written whole.
        expect(disk.downloadStream).not.toHaveBeenCalled();
        expect(s3Service.upload).not.toHaveBeenCalled();
    });

    it('writes a folder\'s markers, its empty subfolders\' too', async () => {
        const { svc, disk, s3Service } = inParts();
        disk.listPaged.mockReturnValue(of({ files: [
            { key: 'tree/', bucket: 'home', size: 0 },
            { key: 'tree/a.txt', bucket: 'home', size: 1 },
            { key: 'tree/empty/', bucket: 'home', size: 0 },
        ] } as any));
        disk.downloadStream.mockImplementation(() => of(new Blob([]).stream()));
        s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));
        const folder: any = fileDescriptor('tree', 0);
        folder.copyMoveItemsHandle.sourceItem = { id: 'tree/', parentId: '', displayPath: 'tree/', name: 'tree', isFolder: true, size: 0 };

        expect(await svc.copyMove(folder)).toBe(true);

        expect(vi.mocked(s3Service.upload).mock.calls.map(([, file]: any) => file.key).sort())
            .toEqual(['in/tree/', 'in/tree/a.txt', 'in/tree/empty/']);
    });

    it('relays whole where only one end can move parts', async () => {
        const readsOnly = inParts();
        delete readsOnly.s3Service.uploadParts;
        readsOnly.disk.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        readsOnly.s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));
        await readsOnly.svc.copyMove(fileDescriptor('big.bin', 40 * MIB));
        expect(readsOnly.disk.readRange).not.toHaveBeenCalled();
        expect(readsOnly.s3Service.upload).toHaveBeenCalled();

        const writesOnly = inParts();
        delete writesOnly.disk.readRange;
        writesOnly.disk.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        writesOnly.s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));
        await writesOnly.svc.copyMove(fileDescriptor('big.bin', 40 * MIB));
        expect(writesOnly.s3Service.uploadParts).not.toHaveBeenCalled();
        expect(writesOnly.s3Service.upload).toHaveBeenCalled();
    });

    it('writes a file of one request whole, as the destination would send it in one PUT', async () => {
        for (const size of [0, MULTIPART_THRESHOLD_BYTES]) {
            const { svc, disk, s3Service } = inParts();
            disk.downloadStream.mockReturnValue(of(new Blob(['x']).stream()));
            s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));

            await svc.copyMove(fileDescriptor('small.bin', size));

            expect(s3Service.uploadParts, `${size} bytes`).not.toHaveBeenCalled();
            expect(s3Service.upload, `${size} bytes`).toHaveBeenCalled();
        }
    });

    it('plans the parts on the file\'s size as the copy starts, not as it was listed', async () => {
        const { svc, disk, wire } = inParts();
        disk.item.mockReturnValue(of({ size: 48 * MIB } as any));

        await svc.copyMove(fileDescriptor('big.bin', 40 * MIB));

        expect(disk.item).toHaveBeenCalledWith(diskScope, 'a/big.bin');
        expect(wire.spans.map(span => span.size)).toEqual([48 * MIB, 48 * MIB, 48 * MIB]);
        expect(wire.completed).toEqual([1, 2, 3]);
    });

    it('writes whole a file that shrank to one request since it was listed', async () => {
        const { svc, disk, s3Service } = inParts();
        disk.item.mockReturnValue(of({ size: 0 } as any));
        disk.downloadStream.mockReturnValue(of(new Blob([]).stream()));
        s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));

        await svc.copyMove(fileDescriptor('big.bin', 40 * MIB));

        expect(s3Service.uploadParts).not.toHaveBeenCalled();
        expect(disk.readRange).not.toHaveBeenCalled();
        expect(s3Service.upload).toHaveBeenCalledTimes(1);
    });

    it('writes whole to a bucket that hides the ETag a part needs', async () => {
        const { svc, disk, s3Service, progress } = inParts({ put: () => throwError(() => new EtagUnreadableError()) });
        disk.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));

        await svc.copyMove(fileDescriptor('big.bin', 40 * MIB));

        expect(s3Service.upload).toHaveBeenCalledTimes(1);
        expect(progress.filesProgress[0].failed).toBeFalsy();
    });

    it('reads each part\'s span of the listed size, and completes the parts in order', async () => {
        const { svc, wire } = inParts();

        await svc.copyMove(fileDescriptor('big.bin', 40 * MIB));

        const sorted = [...wire.spans].sort((a, b) => a.start - b.start);
        expect(sorted).toEqual([
            { start: 0, end: 16 * MIB, size: 40 * MIB },
            { start: 16 * MIB, end: 32 * MIB, size: 40 * MIB },
            { start: 32 * MIB, end: 40 * MIB, size: 40 * MIB },
        ]);
        // Each read is the span its part's PUT covers.
        expect(wire.puts.map(range => [range.start, range.end]).sort((a, b) => a[0] - b[0]))
            .toEqual(sorted.map(span => [span.start, span.end]));
        expect(wire.completed).toEqual([1, 2, 3]);
    });

    it('holds no more parts than the relay\'s concurrency at once, however large the file', async () => {
        const { svc, wire } = inParts();

        await svc.copyMove(fileDescriptor('big.bin', 20 * RELAY_PART_BYTES));

        expect(wire.spans.length).toBe(20);
        expect(wire.mostReading).toBe(RELAY_PART_CONCURRENCY);
    });

    it('reports the bytes written on the object\'s row', async () => {
        const { svc, progress } = inParts();
        const readings: number[] = [];
        const record = progress.objectProgress.bind(progress);
        vi.spyOn(progress, 'objectProgress').mockImplementation((d: any, key: string, loaded: number) => {
            readings.push(loaded);
            record(d, key, loaded);
        });

        await svc.copyMove(fileDescriptor('big.bin', 40 * MIB));

        expect(readings[0]).toBe(0);
        expect(readings[readings.length - 1]).toBe(40 * MIB);
    });

    it('stops the reads in flight on Stop, and asks for no more', async () => {
        const { svc, wire } = inParts({ read: () => new Observable<Blob>(() => undefined) });

        const done = svc.copyMove(fileDescriptor('big.bin', 20 * RELAY_PART_BYTES));
        await vi.waitFor(() => expect(wire.spans.length).toBe(RELAY_PART_CONCURRENCY));
        svc.cancelTransfers();
        await done;
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(wire.readsStopped).toBe(RELAY_PART_CONCURRENCY);
        expect(wire.spans.length).toBe(RELAY_PART_CONCURRENCY);
    });

    it('fails the row with the source\'s reason when the file changed mid-copy', async () => {
        const { svc, progress, wire } = inParts({ read: () => throwError(() => new SourceChangedError()) });

        await svc.copyMove(fileDescriptor('big.bin', 40 * MIB));

        expect(progress.filesProgress[0].failed).toBe(true);
        expect(progress.filesProgress[0].errorMessage).toContain('changed while it was being copied');
        // Not retried: no read of the same revision can fix it.
        expect(wire.spans.length).toBeLessThanOrEqual(RELAY_PART_CONCURRENCY);
        expect(wire.puts.length).toBe(0);
    });

    // Each part is several turns of the loop (the read, the PUT), and inside the zone every one
    // would be a whole-page change detection pass.
    it('copies in passes that do not grow with the parts', async () => {
        const passesFor = async (count: number) => {
            const { svc, zone } = inParts();
            return ticksDuring(zone, () => svc.copyMove(fileDescriptor('big.bin', count * RELAY_PART_BYTES)));
        };

        const few = await passesFor(3);
        const many = await passesFor(24);

        expect(many, `${few} for 3 parts, ${many} for 24`).toBe(few);
        expect(many).toBeLessThanOrEqual(3);
    });
});

describe('FileCopyMoveService — the connector a drag dropped', () => {

    const githubSource: any = { connectionId: 'gh-1', rootId: 'octocat/hello-world' };

    const dragDescriptor = (sourceStorageDescriptor: any = githubSource): any => ({
        sourceStorageDescriptor,
        destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: 'code/main/README.md', parentId: 'code/main/', displayPath: 'code/main/README.md',
                name: 'README.md', isFolder: false, extension: 'md' },
        },
        destinationPrefix: '',
        batchId: 'test-batch',
    });

    function withPanes(panes: Partial<ExplorerPane>[]) {
        const github = fakeConnector();
        const drive = fakeConnector();
        github.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        drive.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        const parts = buildService({ github, drive }, panes);
        parts.s3Service.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        parts.s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));
        parts.s3Service.copy.mockReturnValue(of({ destinationObject: object('README.md') } as any));
        return { github, drive, ...parts };
    }

    const githubPane: Partial<ExplorerPane> = {
        id: 'p1',
        storageDescriptor: { connectionId: 'gh-1', rootId: 'octocat/hello-world', connector: 'github' },
    };

    it('reads the source through the connector of the pane the drag started from', async () => {
        const { github, s3Service, svc } = withPanes([githubPane]);

        await svc.copyMove(dragDescriptor());

        expect(github.downloadStream).toHaveBeenCalled();
        expect(s3Service.upload).toHaveBeenCalled();
        expect(s3Service.copy).not.toHaveBeenCalled();
    });

    it('leaves a source that already names a connector alone', async () => {
        const { github, drive, svc } = withPanes([githubPane]);

        await svc.copyMove(dragDescriptor({ ...githubSource, connector: 'drive' }));

        expect(drive.downloadStream).toHaveBeenCalled();
        expect(github.downloadStream).not.toHaveBeenCalled();
    });

    it('leaves the connector absent when no open pane holds that connection', async () => {
        const { github, s3Service, svc } = withPanes([
            { id: 'p1', storageDescriptor: { connectionId: 'gh-other', rootId: 'octocat/other', connector: 'github' } },
            { id: 'p2', storageDescriptor: null },
        ]);

        await svc.copyMove(dragDescriptor());

        expect(s3Service.copy).toHaveBeenCalled();
        expect(github.downloadStream).not.toHaveBeenCalled();
    });

    it('does not write the connector back into the descriptor it was handed', async () => {
        const { svc } = withPanes([githubPane]);
        const descriptor = dragDescriptor();

        await svc.copyMove(descriptor);

        expect(descriptor.sourceStorageDescriptor.connector).toBeUndefined();
    });
});

/**
 * A drop as the drop area hands it over: the payload the source pane wrote, through the same parse,
 * which keeps no connector but This PC's. Whether the item is then read through its own connector,
 * for a drag out of a WebDAV or a GitHub pane.
 */
describe('FileCopyMoveService — the connector a dropped drag is read through', () => {
    const destination = { connectionId: 'cid-1', rootId: 'dst-bucket' };
    const sources = {
        webdav: { connectionId: 'dav-1', rootId: '', connector: 'webdav' as const },
        github: { connectionId: 'gh-1', rootId: 'octocat/hello-world', connector: 'github' as const },
    };
    const readme = { id: 'docs/README.md', parentId: 'docs/', displayPath: 'docs/README.md',
        name: 'README.md', isFolder: false, extension: 'md', size: 5 };

    /** The source as the drop area parses it out of what the source pane's dragstart wrote. */
    const dropped = (source: object) => parseExplorerDragPayload(JSON.stringify({ source, items: [readme] }))!.source;

    function setUp(panes: Partial<ExplorerPane>[], saved: Partial<Connection>[]) {
        const webdav = fakeConnector();
        const github = fakeConnector();
        for (const connector of [webdav, github]) {
            connector.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        }
        const parts = buildService({ webdav, github }, panes, 0, saved);
        parts.s3Service.listItems.mockReturnValue(of({ rows: [] }));
        parts.s3Service.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));
        parts.s3Service.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));
        parts.s3Service.copy.mockReturnValue(of({ destinationObject: object('README.md') } as any));
        return { connectors: { webdav, github }, ...parts };
    }

    const drop = (source: object): any => ({
        sourceStorageDescriptor: dropped(source),
        destinationStorageDescriptor: destination,
        copyMoveItemsHandle: { action: 'copy', sourceItem: readme },
        destinationPrefix: '',
        batchId: 'drop-batch',
    });

    for (const kind of ['webdav', 'github'] as const) {
        const source = sources[kind];

        it(`loses the ${kind} connector at the parse, as it should: the drag is untrusted`, () => {
            expect(dropped(source).connector).toBeUndefined();
        });

        it(`reads a ${kind} drag from a pane of this window through ${kind}`, async () => {
            const { connectors, s3Service, svc } = setUp([{ id: 'p1', storageDescriptor: source }, { id: 'p2', storageDescriptor: destination }], []);

            expect(await svc.copyMoveChecked([drop(source)])).toEqual([true]);

            expect(connectors[kind].downloadStream).toHaveBeenCalled();
            expect(s3Service.copy).not.toHaveBeenCalled();
            expect(s3Service.upload).toHaveBeenCalled();
        });

        // Another tab or window has panes of its own: none here shows the source.
        it(`reads a ${kind} drag from another window through the connector its connection was saved with`, async () => {
            const { connectors, s3Service, svc } = setUp([{ id: 'p2', storageDescriptor: destination }],
                [{ connectionId: source.connectionId, connector: kind }]);

            expect(await svc.copyMoveChecked([drop(source)])).toEqual([true]);

            expect(connectors[kind].downloadStream).toHaveBeenCalled();
            expect(s3Service.copy).not.toHaveBeenCalled();
        });
    }

    it('takes nothing but the saved connection\'s connector: a payload that names one is still parsed blind', async () => {
        const { connectors, svc } = setUp([], [{ connectionId: 'dav-1', connector: 'webdav' }]);

        await svc.copyMoveChecked([drop({ ...sources.webdav, connector: 'github' })]);

        expect(connectors.webdav.downloadStream).toHaveBeenCalled();
        expect(connectors.github.downloadStream).not.toHaveBeenCalled();
    });

    it('reads a connection saved with no connector, or not saved here, as S3', async () => {
        const { connectors, s3Service, svc } = setUp([], [{ connectionId: 'cid-2' }]);

        await svc.copyMoveChecked([drop({ connectionId: 'cid-2', rootId: 'src-bucket' })]);
        await svc.copyMoveChecked([drop({ connectionId: 'account-1', rootId: 'src-bucket' })]);

        expect(s3Service.copy).toHaveBeenCalledTimes(2);
        expect(connectors.webdav.downloadStream).not.toHaveBeenCalled();
    });
});

/** A folder move within one connection whose connector moves a folder whole (`moveFolder`), as This PC's does. */
describe('FileCopyMoveService — a folder moved whole', () => {
    const home = { connectionId: 'this-pc', rootId: 'home', connector: 'disk' as const };
    const documents = { ...home, rootId: 'documents' };
    const photos = { id: 'photos/', parentId: '', displayPath: 'photos/', name: 'photos', isFolder: true, extension: '' };

    function setUp(moved: boolean) {
        const disk = fakeConnector();
        disk.moveFolder = vi.fn(() => of(moved));
        disk.listPaged.mockReturnValue(of({ files: [object('photos/a.jpg')] }));
        disk.copy.mockImplementation((_s, source, _b, key, move) => of({ sourceObject: source, destinationObject: { ...source, key }, moved: move }));
        const parts = buildService({ disk });
        const changes: ExplorerChange[] = [];
        parts.svc.changes$.subscribe(change => changes.push(change));
        return { disk, changes, ...parts };
    }

    const move = (action: 'move' | 'copy' = 'move', destination: any = documents): any => ({
        sourceStorageDescriptor: home,
        destinationStorageDescriptor: destination,
        copyMoveItemsHandle: { action, sourceItem: photos },
        destinationPrefix: 'archive/',
        batchId: 'b1',
    });

    it('moves it by one call, walks nothing, and draws it where it landed and gone where it left', async () => {
        const { disk, changes, progress, svc } = setUp(true);
        const results: FileTransferResult[] = [];
        svc.result$.subscribe(result => results.push(result));

        expect(await svc.copyMove(move())).toBe(true);

        // The tree-table hears arrivals on result$ alone.
        expect(results).toEqual([expect.objectContaining({
            destinationObject: expect.objectContaining({ key: 'archive/photos/' }), moved: true,
            destination: { connectionId: 'this-pc', rootId: 'documents' },
        })]);

        expect(disk.moveFolder).toHaveBeenCalledWith(home, 'photos/', documents, 'archive/photos/');
        expect(disk.listPaged).not.toHaveBeenCalled();
        expect(disk.copy).not.toHaveBeenCalled();
        expect(changes).toContainEqual(expect.objectContaining({
            storage: { connectionId: 'this-pc', rootId: 'documents' }, parentId: 'archive/', entryIsFolder: true,
            entry: expect.objectContaining({ row: expect.objectContaining({ id: 'archive/photos/', isFolder: true }) }),
        }));
        expect(changes).toContainEqual(expect.objectContaining({
            storage: { connectionId: 'this-pc', rootId: 'home' }, parentId: '', entry: { row: photos, gone: true },
        }));
        expect(progress.overallProgress().completed).toBe(1);
    });

    it('lands under the name the preflight gave it', async () => {
        const { disk, svc } = setUp(true);

        await svc.copyMove({ ...move(), targetName: 'photos (1)' });

        expect(disk.moveFolder).toHaveBeenCalledWith(home, 'photos/', documents, 'archive/photos (1)/');
    });

    it('walks it file by file where the connector cannot move it whole', async () => {
        const { disk, svc } = setUp(false);

        expect(await svc.copyMove(move())).toBe(true);

        expect(disk.moveFolder).toHaveBeenCalled();
        expect(disk.listPaged).toHaveBeenCalled();
        expect(disk.copy).toHaveBeenCalledWith(home, expect.objectContaining({ key: 'photos/a.jpg' }), 'documents', 'archive/photos/a.jpg', true, documents, expect.anything());
    });

    it('walks it where the one-step move fails', async () => {
        const { disk, svc } = setUp(true);
        disk.moveFolder = vi.fn(() => throwError(() => new Error('This is no longer on this computer.')));

        expect(await svc.copyMove(move())).toBe(true);

        expect(disk.copy).toHaveBeenCalledWith(home, expect.objectContaining({ key: 'photos/a.jpg' }), 'documents', 'archive/photos/a.jpg', true, documents, expect.anything());
    });

    it('is never asked for a copy, or a move into another connection', async () => {
        const { disk, svc } = setUp(true);

        await svc.copyMove(move('copy'));
        await svc.copyMove(move('move', { connectionId: 'cid-1', rootId: 'bucket' }));

        expect(disk.moveFolder).not.toHaveBeenCalled();
    });
});

describe('FileCopyMoveService — names the destination already holds', () => {
    let s3Service: MockedObject<Connector>;
    let progress: TransferProgressData;
    let prompt: MockedObject<ConflictPromptService>;
    let appMessages: MockedObject<AppMessagesService>;
    let svc: FileCopyMoveService;

    const sd: any = { connectionId: 'cid-1', rootId: 'bucket' };
    const fileItem = (key: string): ExplorerItem => ({ id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop(), isFolder: false, extension: 'txt' });
    const drop = (key: string, action: 'copy' | 'move' = 'copy'): any => ({
        sourceStorageDescriptor: sd,
        destinationStorageDescriptor: sd,
        destinationPrefix: 'to/',
        batchId: 'drop-batch',
        copyMoveItemsHandle: { action, sourceItem: fileItem(key) },
    });

    beforeEach(() => {
        ({ s3Service, progress, prompt, svc, appMessages } = buildService());
        s3Service.copy.mockImplementation((_s, source, _b, key, moved) => of({ sourceObject: source, destinationObject: { ...source, key }, moved }));
        s3Service.listItems.mockReturnValue(of({ rows: [fileItem('to/a.txt')] }));
    });

    it('asks before writing over a file, and writes nothing when cancelled', async () => {
        prompt.ask.mockResolvedValue(null);

        expect(await svc.copyMoveChecked([drop('from/a.txt')])).toBeNull();

        expect(prompt.ask).toHaveBeenCalledTimes(1);
        expect(s3Service.copy).not.toHaveBeenCalled();
        expect(progress.filesProgress.length).toBe(0);
    });

    it('leaves a skipped file and its source alone, and says so in the panel', async () => {
        prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'skip']]));

        await svc.copyMoveChecked([drop('from/a.txt', 'move')]);

        expect(s3Service.copy).not.toHaveBeenCalled();
        expect(progress.filesProgress[0].skipped).toBe(true);
        expect(progress.overallProgress().skipped).toBe(1);
    });

    // Nothing moved, so a paste must keep the cut on the clipboard.
    it('does not report a skipped move as transferred', async () => {
        const succeeded = vi.fn();
        svc.itemSucceeded$.subscribe(succeeded);
        prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'skip']]));

        expect(await svc.copyMoveChecked([drop('from/a.txt', 'move')])).toEqual([false]);

        expect(succeeded).not.toHaveBeenCalled();
    });

    it('writes a kept copy under its new name', async () => {
        prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'keepBoth']]));

        await svc.copyMoveChecked([drop('from/a.txt')]);

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'to/a (1).txt', false, sd, expect.any(Function));
    });

    it('writes over the file on Replace', async () => {
        prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'replace']]));

        await svc.copyMoveChecked([drop('from/a.txt')]);

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.anything(), 'bucket', 'to/a.txt', false, sd, expect.any(Function));
    });

    it('asks once for a whole batch', async () => {
        s3Service.listItems.mockReturnValue(of({ rows: [fileItem('to/a.txt'), fileItem('to/b.txt')] }));
        prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'skip'], ['to/b.txt', 'skip']]));

        await svc.copyMoveChecked([drop('from/a.txt'), drop('from/b.txt')]);

        expect(prompt.ask).toHaveBeenCalledTimes(1);
        expect(vi.mocked(prompt.ask).mock.lastCall[0].conflicts.length).toBe(2);
    });

    describe('the count of moves out of a storage', () => {
        const turns = async (n = 5) => {
            for (let i = 0; i < n; i++) {
                await new Promise(resolve => setTimeout(resolve));
            }
        };
        let left: FoldersLeft[];

        beforeEach(() => {
            left = foldersLeftOf(svc);
            s3Service.listItems.mockReturnValue(of({ rows: [] }));
        });

        // A connector that throws while starting its listing ends that move: it must not hold
        // every later move's event back for good.
        it('lets go of a move whose listing throws as it starts', async () => {
            s3Service.listPaged.mockImplementation(() => { throw new Error('No connector'); });
            const folder: ExplorerItem = { id: 'from/f/', parentId: 'from/', displayPath: 'from/f/', name: 'f',
                isFolder: true, extension: '' };
            expect(await svc.copyMove({ ...drop('from/x.txt', 'move'),
                copyMoveItemsHandle: { action: 'move', sourceItem: folder } })).toBe(false);

            await svc.copyMove(drop('from/a.txt', 'move'));

            expect(left.length).toBe(1);
            expect(left[0].folderIds).toEqual(['from/']);
        });

        // Each dropped item has its own batch, and a connector that answers the destination a
        // turn later (GitHub) starts them turns apart: the drag still ends once.
        it('holds a drag open until its last item has started, where the destination answers late', async () => {
            const chains: Subject<any>[] = [];
            s3Service.ancestors.mockImplementation(() => {
                const chain = new Subject<any>();
                chains.push(chain);
                return chain;
            });
            const answer = (i: number) => {
                chains[i].next([{ id: '' }, { id: 'to/' }]);
                chains[i].complete();
            };

            const drag = Promise.all([
                svc.copyMoveChecked([{ ...drop('from/a.txt', 'move'), batchId: 'drop-a' }]),
                svc.copyMoveChecked([{ ...drop('from/sub/b.txt', 'move'), batchId: 'drop-b' }]),
            ]);
            await turns();
            answer(0);
            await turns();
            expect(chains.length, 'one chain per item').toBe(3);
            answer(1);
            await turns();
            expect(left, 'while the second item has not started').toEqual([]);

            answer(2);
            await drag;

            expect(left.length).toBe(1);
            expect([...left[0].folderIds].sort()).toEqual(['from/', 'from/sub/']);
        });

        it('notes what an object left even when something after its move throws', async () => {
            const parts = buildService();
            parts.analyticsService.trackFileCopyMove.mockImplementation(() => {
                throw new Error('analytics down');
            });
            parts.s3Service.copy.mockImplementation((_s, source, _b, key, moved) => of({ sourceObject: source, destinationObject: { ...source, key }, moved }));
            const seen = foldersLeftOf(parts.svc);

            await parts.svc.copyMove(drop('from/a.txt', 'move'));

            expect(seen.length).toBe(1);
            expect(seen[0].folderIds).toEqual(['from/']);
        });

        it('does not count a move into another connection, which runs as a copy', async () => {
            const hanging = new Subject<any>();
            s3Service.copy.mockImplementation((_s, source, _b, key, moved) => source.key === 'from/c.txt'
                ? hanging : of({ sourceObject: source, destinationObject: { ...source, key }, moved }));
            void svc.copyMoveChecked([{ ...drop('from/c.txt', 'move'),
                    destinationStorageDescriptor: { connectionId: 'cid-2', rootId: 'bucket' } }]);
            await turns();
            expect(s3Service.copy, 'the copy is under way').toHaveBeenCalled();

            await svc.copyMove(drop('from/a.txt', 'move'));

            expect(left.length).toBe(1);
            expect(left[0].folderIds).toEqual(['from/']);
        });
    });

    // A multi-item drag emits once per item, in one tick.
    it('gathers the items of one drag into one question and one plan', async () => {
        s3Service.listItems.mockReturnValue(of({ rows: [fileItem('to/x.txt')] }));
        prompt.ask.mockResolvedValue(new Map([['to/x.txt', 'keepBoth']]));

        const first = svc.copyMoveChecked([drop('from/x.txt')]);
        const second = svc.copyMoveChecked([drop('from/x (1).txt')]);

        expect(await first).toEqual([true]);
        expect(await second).toEqual([true]);
        expect(prompt.ask).toHaveBeenCalledTimes(1);
        // Planned together, the kept copy steps past the name the other item takes.
        const written = vi.mocked(s3Service.copy).mock.calls.map(args => args[3]);
        expect(written).toEqual(['to/x (2).txt', 'to/x (1).txt']);
    });

    it('still asks when the destination chain cannot be resolved', async () => {
        s3Service.ancestors.mockReturnValue(throwError(() => new Error('offline')));
        prompt.ask.mockResolvedValue(null);

        await svc.copyMoveChecked([drop('from/a.txt')]);

        expect(prompt.ask).toHaveBeenCalledTimes(1);
    });

    it('does not count a skipped object as copied when the panel is stopped', async () => {
        prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'skip']]));
        await svc.copyMoveChecked([drop('from/a.txt')]);
        (svc as any).progressDialogReference = { close: () => { } };

        (svc as any).stopAndClose();

        expect(appMessages.showInfo).toHaveBeenCalledWith('Transfer finished — 0 of 1 objects copied, 1 skipped');
    });

    // copyMove refuses it with its own warning; a prompt first would ask about a no-op.
    it('does not ask about an item dropped back into its own folder', async () => {
        await svc.copyMoveChecked([{ ...drop('to/a.txt'), destinationPrefix: 'to/' }]);

        expect(prompt.ask).not.toHaveBeenCalled();
    });
});

describe('FileCopyMoveService — undo of a move', () => {
    let s3Service: MockedObject<Connector>;
    let undo: MockedObject<UndoService>;
    let svc: FileCopyMoveService;

    const sd: any = { connectionId: 'cid-1', rootId: 'bucket' };
    const fileItem = (key: string): ExplorerItem => ({ id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop(), isFolder: false, extension: 'txt' });
    const drop = (key: string, action: 'copy' | 'move', destination: any = sd): any => ({
        sourceStorageDescriptor: sd,
        destinationStorageDescriptor: destination,
        destinationPrefix: 'to/',
        batchId: 'drop-batch',
        copyMoveItemsHandle: { action, sourceItem: fileItem(key) },
    });

    beforeEach(() => {
        ({ s3Service, undo, svc } = buildService());
        s3Service.copy.mockImplementation((_s, source, _b, key, moved) => of({ sourceObject: source, destinationObject: { ...source, key }, moved }));
    });

    it('offers to move it back, and the undo moves it back to where it was', async () => {
        await svc.copyMoveChecked([drop('from/a.txt', 'move')]);

        const offer = vi.mocked(undo.offer).mock.lastCall[0];
        expect(offer.message).toBe('Moved a.txt to to');
        s3Service.copy.mockClear();
        offer.undo();
        await new Promise(resolve => setTimeout(resolve));

        expect(s3Service.copy).toHaveBeenCalledTimes(1);

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.objectContaining({ key: 'to/a.txt' }), 'bucket', 'from/a.txt', true, expect.anything(), expect.any(Function));
        // The move back offers no undo of its own.
        expect(undo.offer).toHaveBeenCalledTimes(1);
    });

    it('moves a kept copy back under its old name', async () => {
        s3Service.listItems.mockReturnValue(of({ rows: [fileItem('to/a.txt')] }));
        (svc as any).preflight.prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'keepBoth']]));
        await svc.copyMoveChecked([drop('from/a.txt', 'move')]);
        s3Service.listItems.mockReturnValue(of({ rows: [] }));
        s3Service.copy.mockClear();

        vi.mocked(undo.offer).mock.lastCall[0].undo();
        await new Promise(resolve => setTimeout(resolve));

        expect(s3Service.copy).toHaveBeenCalledTimes(1);

        expect(s3Service.copy).toHaveBeenCalledWith(sd, expect.objectContaining({ key: 'to/a (1).txt' }), 'bucket', 'from/a.txt', true, expect.anything(), expect.any(Function));
    });

    it('offers nothing for a copy, or for a move that ran as a copy into another connection', async () => {
        await svc.copyMoveChecked([drop('from/a.txt', 'copy')]);
        await svc.copyMoveChecked([drop('from/b.txt', 'move', { connectionId: 'cid-2', rootId: 'other' })]);

        expect(undo.offer).not.toHaveBeenCalled();
    });

    // Moving back would take a file that replaced another away, and leave neither.
    it('offers nothing for a move that replaced a file', async () => {
        s3Service.listItems.mockReturnValue(of({ rows: [fileItem('to/a.txt')] }));
        (svc as any).preflight.prompt.ask.mockResolvedValue(new Map([['to/a.txt', 'replace']]));

        await svc.copyMoveChecked([drop('from/a.txt', 'move')]);

        expect(undo.offer).not.toHaveBeenCalled();
    });

    // Moving the merged folder back would take the files that were already there with it.
    it('offers nothing for a folder that merged into one already there', async () => {
        const folder: ExplorerItem = { id: 'from/pics/', parentId: 'from/', displayPath: 'pics', name: 'pics', isFolder: true, extension: '' };
        s3Service.listItems.mockReturnValue(of({ rows: [{ ...folder, id: 'to/pics/', parentId: 'to/' }] }));
        s3Service.listPaged.mockReturnValue(of({ files: [{ key: 'from/pics/a.jpg', bucket: 'bucket', size: 1, lastModified: '' }] }));

        await svc.copyMoveChecked([{ ...drop('from/pics/', 'move'), copyMoveItemsHandle: { action: 'move', sourceItem: folder } }]);

        expect(undo.offer).not.toHaveBeenCalled();
    });

    it('offers nothing for what failed', async () => {
        s3Service.copy.mockReturnValue(throwError(() => new Error('nope')));

        await svc.copyMoveChecked([drop('from/a.txt', 'move')]);

        expect(undo.offer).not.toHaveBeenCalled();
    });
});

describe('FileCopyMoveService — change detection', () => {
    /** Long, so that only the first change and a queue gone idle draw, whatever the machine's pace. */
    const FLUSH_MS = 60_000;

    function folderOf(count: number) {
        return of({ files: Array.from({ length: count }, (_, i) => object(`a/f${i}.txt`)) });
    }

    async function passesFor(count: number, setUp: (parts: ServiceParts) => void, descriptor = folderDescriptor()): Promise<{
        passes: number;
        ok: boolean;
        changes: boolean[];
    }> {
        const webdav = fakeConnector();
        const parts = buildService({ webdav }, [], FLUSH_MS);
        parts.s3Service.listPaged.mockReturnValue(folderOf(count) as any);
        webdav.upload.mockImplementation((_scope: any, file: any) => answersLater(parts.zone, () => ({ status: 'completed', uploadingFile: file } as any)));
        setUp(parts);
        const changes: boolean[] = [];
        parts.svc.changes$.subscribe(() => changes.push(NgZone.isInAngularZone()));
        let ok = false;
        const passes = await ticksDuring(parts.zone, async () => {
            ok = await parts.svc.copyMove(descriptor);
        });
        return { passes, ok, changes };
    }

    const sameConnector = ({ s3Service, zone }: ServiceParts) => s3Service.copy.mockImplementation((_scope: any, source: any, bucket: string, key: string) => answersLater(zone, () => ({ sourceObject: source, destinationObject: { ...source, bucket, key }, moved: false })));

    it('copies a folder within a connector in passes that do not grow with its objects', async () => {
        const few = await passesFor(5, sameConnector);
        const many = await passesFor(60, sameConnector);

        expect(many.ok).toBe(true);
        expect(many.changes.length).toBeGreaterThanOrEqual(60);
        expect(many.changes).not.toContain(false);
        expect(Math.max(few.passes, many.passes), `${few.passes} for 5, ${many.passes} for 60`).toBeLessThanOrEqual(3);
    });

    const toWebDav = (): any => ({
        ...folderDescriptor(),
        destinationStorageDescriptor: { connectionId: 'dav-1', connector: 'webdav', rootId: '/' },
    });

    it('relays a folder to another connector in passes that do not grow with its objects', async () => {
        const relayed = ({ s3Service }: ServiceParts) => s3Service.downloadStream.mockImplementation(() => of(new Blob(['x']).stream()));
        const few = await passesFor(5, relayed, toWebDav());
        const many = await passesFor(60, relayed, toWebDav());

        expect(many.ok).toBe(true);
        expect(many.changes.length).toBeGreaterThanOrEqual(60);
        expect(Math.max(few.passes, many.passes), `${few.passes} for 5, ${many.passes} for 60`).toBeLessThanOrEqual(3);
    });

    // A paste dispatches one batch per selected item, all under one batch id.
    it('pastes separate files in passes that do not grow with their number', async () => {
        const passesForPaste = async (count: number) => {
            const parts = buildService({}, [], FLUSH_MS);
            sameConnector(parts);
            const pasted = Array.from({ length: count }, (_, i): any => ({
                ...minimalDescriptor,
                copyMoveItemsHandle: {
                    action: 'copy',
                    sourceItem: { id: `f${i}.txt`, parentId: '', displayPath: `f${i}.txt`, name: `f${i}.txt`, isFolder: false, extension: 'txt' },
                },
                destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
                batchId: 'one-paste',
            }));
            let outcomes: boolean[] = [];
            const passes = await ticksDuring(parts.zone, async () => {
                outcomes = await Promise.all(pasted.map(descriptor => parts.svc.copyMove(descriptor)));
            });
            return { passes, outcomes };
        };

        const few = await passesForPaste(5);
        const many = await passesForPaste(60);

        expect(many.outcomes.every(Boolean)).toBe(true);
        expect(Math.max(few.passes, many.passes), `${few.passes} for 5, ${many.passes} for 60`).toBeLessThanOrEqual(3);
    });

    // A batch's job promises settle a drawing later, so the batch can sit finished but unsettled
    // while another batch copies on. A Stop then must not report it as failed.
    it('reports a batch that finished before a Stop as done, and the one it stopped as not', async () => {
        const { s3Service, svc } = buildService({}, [], FLUSH_MS);
        const file = (key: string): any => ({
            ...minimalDescriptor,
            copyMoveItemsHandle: {
                action: 'copy',
                sourceItem: { id: key, parentId: '', displayPath: key, name: key, isFolder: false, extension: 'txt' },
            },
            destinationStorageDescriptor: { connectionId: 'cid-1', rootId: 'dst-bucket' },
        });
        s3Service.copy.mockImplementation((_scope: any, source: any) => source.key === 'slow.txt'
            ? new Observable(() => { })
            : of({ sourceObject: source, destinationObject: source, moved: false } as any));

        const stopped = svc.copyMove(file('slow.txt'));
        const finished = svc.copyMove(file('quick.txt'));
        await new Promise(resolve => setTimeout(resolve));
        svc.cancelTransfers();

        expect(await finished, 'finished before the Stop').toBe(true);
        expect(await stopped, 'stopped').toBe(false);
    });

    it('starts each object outside the zone', async () => {
        const startedInZone: boolean[] = [];
        await passesFor(3, parts => parts.s3Service.copy.mockImplementation((_scope: any, source: any, bucket: string, key: string) => {
            startedInZone.push(NgZone.isInAngularZone());
            return answersLater(parts.zone, () => ({ sourceObject: source, destinationObject: { ...source, bucket, key }, moved: false }));
        }));

        expect(startedInZone).toEqual([false, false, false]);
    });
});

describe('FileCopyMoveService — copies queued ahead', () => {
    const other: any = { connectionId: 'cid-2', rootId: 'other-bucket' };
    const toOtherConnection = (): any => ({ ...folderDescriptor(), destinationStorageDescriptor: other });

    it('names each listed object and the key it lands at, then releases the batch', async () => {
        const { s3Service, svc } = buildService();
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt'), object('a/b/2.txt')] } as any));
        // Read inside the fake but asserted below: the service catches what a fake throws, so an
        // expect here would fail as a copy, not as the test.
        const announcedBeforeCopy: boolean[] = [];
        s3Service.copy.mockImplementation(() => {
            announcedBeforeCopy.push(vi.mocked(s3Service.copiesQueued).mock.calls.length > 0);
            return of({} as any);
        });

        await svc.copyMove(toOtherConnection());

        // Announced before any copy starts, or there is nothing to sign ahead.
        expect(announcedBeforeCopy).toEqual([true, true]);

        const queued = vi.mocked(s3Service.copiesQueued).mock.calls;
        expect(queued.map(([, , batchId]) => batchId), 'one call for the page').toEqual(['test-batch']);
        expect(queued.flatMap(([, , , objects]) => objects)).toEqual([
            { sourceKey: 'a/1.txt', key: 'a/1.txt' },
            { sourceKey: 'a/b/2.txt', key: 'a/b/2.txt' },
        ]);
        expect(queued[0][0]).toEqual(toOtherConnection().sourceStorageDescriptor);
        expect(queued[0][1]).toEqual(other);
        expect(s3Service.releaseBatch).toHaveBeenCalledWith('test-batch');
    });

    // The first copy signs the first batch; were it to start before the rest of its page was
    // named, that batch would hold one object whatever the dispatch path's timing.
    it('names every object of a listed page before the first of them starts', async () => {
        const { s3Service, svc } = buildService();
        const files = Array.from({ length: 20 }, (_, i) => object(`a/${i}.txt`));
        s3Service.listPaged.mockReturnValue(of({ files } as any));
        const namedWhenCopied: number[] = [];
        s3Service.copy.mockImplementation(() => {
            namedWhenCopied.push(vi.mocked(s3Service.copiesQueued).mock.calls.reduce((named, [, , , objects]) => named + objects.length, 0));
            return of({} as any);
        });

        await svc.copyMove(toOtherConnection());

        expect(namedWhenCopied.length).toBe(20);
        expect(namedWhenCopied[0], 'named when the first copy started').toBe(20);
    });

    it('releases the batch when the copy is stopped', async () => {
        const { s3Service, svc } = buildService();
        s3Service.listPaged.mockReturnValue(of({ files: [object('a/1.txt')] } as any));
        s3Service.copy.mockReturnValue(new Observable(() => { }));

        const done = svc.copyMove(toOtherConnection());
        expect(s3Service.releaseBatch).not.toHaveBeenCalled();
        svc.cancelTransfers();
        await done;

        expect(s3Service.releaseBatch).toHaveBeenCalledWith('test-batch');
    });

    it('queues nothing for a copy to another connector, whose bytes the browser relays', async () => {
        const drive = fakeConnector();
        drive.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));
        const { s3Service, svc } = buildService({ drive });
        s3Service.downloadStream.mockReturnValue(of(new Blob(['hello']).stream()));

        await svc.copyMove({
            ...minimalDescriptor,
            destinationStorageDescriptor: { connectionId: 'drive:a@b.c', connector: 'drive', rootId: 'folder1' },
        });

        expect(s3Service.copiesQueued).not.toHaveBeenCalled();
        expect(drive.copiesQueued).not.toHaveBeenCalled();
    });
});

describe('FileCopyMoveService — S3 to This PC, by the source\'s own link', () => {
    const diskScope = { connectionId: 'this-pc', connector: 'disk', rootId: 'home' };
    const bucketScope = { connectionId: 'cid-1', rootId: 'src-bucket' };
    const toDisk = (name: string, size: number): any => ({
        sourceStorageDescriptor: bucketScope,
        destinationStorageDescriptor: diskScope,
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id: `a/${name}`, parentId: 'a/', displayPath: `a/${name}`, name, isFolder: false, extension: 'bin', size },
        },
        destinationPrefix: 'in/',
        batchId: 'test-batch',
    });

    function linked() {
        const disk = fakeConnector();
        disk.saveFromUrl = vi.fn((_scope: any, _id: string, _url: string, onProgress?: (n: number) => void) => {
            onProgress?.(5);
            return of(5);
        }) as any;
        const parts = buildService({ disk } as any);
        return { ...parts, disk };
    }

    it('hands the disk the signed link alone, and no byte passes the page', async () => {
        const { svc, disk, s3Service } = linked();
        s3Service.streamingUrl.mockReturnValue(of('https://bucket.example/a/big.bin?X-Amz-Signature=s'));

        expect(await svc.copyMove(toDisk('big.bin', 40 * 1024 * 1024))).toBe(true);

        expect(disk.saveFromUrl).toHaveBeenCalledTimes(1);
        expect(vi.mocked(disk.saveFromUrl).mock.lastCall.slice(0, 3))
            .toEqual([diskScope, 'in/big.bin', 'https://bucket.example/a/big.bin?X-Amz-Signature=s']);
        expect(s3Service.downloadStream).not.toHaveBeenCalled();
        expect(disk.upload).not.toHaveBeenCalled();
    });

    it('reads the file whole where the source has no plain link for it', async () => {
        for (const link of [undefined, 'blob:app/1']) {
            const { svc, disk, s3Service } = linked();
            s3Service.streamingUrl.mockReturnValue(of(link));
            s3Service.downloadStream.mockReturnValue(of(new Blob(['hi']).stream()));
            disk.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));

            expect(await svc.copyMove(toDisk('in-archive.bin', 2))).toBe(true);

            expect(disk.saveFromUrl).not.toHaveBeenCalled();
            expect(disk.upload).toHaveBeenCalledTimes(1);
        }
    });
    it('reads the file in the page where the link works only from there (the disk was refused it)', async () => {
        const { svc, disk, s3Service } = linked();
        s3Service.streamingUrl.mockReturnValue(of('https://server.example/recording/1'));
        disk.saveFromUrl = vi.fn(() => throwError(() => new SourceLinkRefused('The source answered HTTP 403.'))) as any;
        s3Service.downloadStream.mockReturnValue(of(new Blob(['hi']).stream()));
        disk.upload.mockReturnValue(of({ status: 'completed', uploadingFile: null } as any));

        expect(await svc.copyMove(toDisk('talk.mp4', 2))).toBe(true);

        expect(disk.saveFromUrl).toHaveBeenCalledTimes(1);
        expect(disk.upload).toHaveBeenCalledTimes(1);
    });
});
