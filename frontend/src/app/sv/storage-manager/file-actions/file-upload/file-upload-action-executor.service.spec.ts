import type { Mock, MockedObject } from 'vitest';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { UndoService } from '../undo/undo.service';
import { WritePreflightService } from '../write-preflight/write-preflight.service';
import { ConflictPromptService } from '../write-preflight/conflict-prompt.service';
import { HttpErrorResponse } from '@angular/common/http';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConfirmationService, MessageService } from 'primeng/api';
import { NEVER, Observable, Subject, defer, finalize, firstValueFrom, map, of, take, throwError } from 'rxjs';
import { FileUploadActionExecutorService } from './file-upload-action-executor.service';
import { PAGE_FLUSH_MS } from '../../common/page-flush';
import { answersLater, ticksDuring } from '../../connectors/s3/testing/fake-s3-client';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { FilesUploadDescriptor } from '../../../common/directives/file-drop-area/dropped-files';
import { UploadProgressData } from './file-upload-processor/UploadProgressData';
import { UploadOutcome } from '../../connectors/upload-progress';

import { MAX_MULTIPART_BYTES, MAX_SINGLE_PUT_BYTES, MULTIPART_THRESHOLD_BYTES } from '../../service/multipart-plan';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { ActionOverlayService } from '../action-overlay.service';
import { BucketSearchService } from '../../search/bucket-search.service';
import { UploadingFile } from '../../service/dto/uploading-file';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ExplorerChange } from '../../common/explorer-change';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { spyObj } from '../../../../../testing/spy-obj';

// File's size is read-only, so fake it rather than allocating gigabytes.
function fileOfSize(name: string, size: number): File {
    const file = new File(['x'], name);
    Object.defineProperty(file, 'size', { value: size });
    return file;
}

function batchOf(...files: [
    name: string,
    size: number
][]): FilesUploadDescriptor {
    return new FilesUploadDescriptor({ connectionId: 'c1', rootId: 'b1' } as any, '', files.map(([name, size]) => ({ relativePath: '', file: fileOfSize(name, size) })) as any);
}

function descriptorFor(name: string, size = 10): FilesUploadDescriptor {
    return batchOf([name, size]);
}

/** Long, so that only a settled batch or an explicit flush draws, whatever the machine's pace. */
const FLUSH_MS = 60_000;

function completed(file: UploadingFile): Observable<UploadOutcome> {
    return of({ status: 'completed', uploadingFile: file } as UploadOutcome);
}

describe('FileUploadActionExecutorService', () => {
    let service: FileUploadActionExecutorService;
    let storage: MockedObject<Connector>;
    let messageService: MockedObject<MessageService>;
    let analytics: MockedObject<AnalyticsService>;
    let dialogService: MockedObject<DialogService>;
    // The onClose subject wired into the dialog config the executor opens; tests fire
    // it to simulate the user closing the progress dialog mid-upload.
    let dialogOnClose: Subject<unknown>;
    let confirmationService: MockedObject<ConfirmationService>;
    let overlay: ActionOverlayService;
    let dialogClose: Mock;
    let bucketSearch: MockedObject<BucketSearchService>;
    let layoutService: MockedObject<LayoutService>;
    let types: MockedObject<ConnectionTypeResolver>;
    let prompt: MockedObject<ConflictPromptService>;
    let connections: MockedObject<DynamicS3ConnectionService>;

    beforeEach(() => {
        storage = fakeConnector();
        types = spyObj<ConnectionTypeResolver>('ConnectionTypeResolver', ['typeOf']);
        types.typeOf.mockReturnValue(of(ConnectionTypeEnum.cloud));
        messageService = spyObj<MessageService>('MessageService', ['add']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackUploadBatch', 'trackFileUploadFailed', 'trackUploadCompleted']);
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getConnection']);
        connections.getConnection.mockReturnValue(of({ serviceEndpoint: 'https://acct.r2.cloudflarestorage.com' } as any));
        dialogOnClose = new Subject<unknown>();
        dialogService = spyObj<DialogService>('DialogService', ['open']);
        dialogClose = vi.fn();
        dialogService.open.mockReturnValue({ onClose: dialogOnClose, close: dialogClose } as unknown as DynamicDialogRef);
        confirmationService = spyObj<ConfirmationService>('ConfirmationService', ['confirm']);
        layoutService = spyObj<LayoutService>('LayoutService', ['isMobile']);
        layoutService.isMobile.mockReturnValue(false);
        bucketSearch = spyObj<BucketSearchService>('BucketSearchService', ['invalidate']);
        prompt = spyObj<ConflictPromptService>('ConflictPromptService', ['ask']);

        TestBed.configureTestingModule({
            providers: [
                FileUploadActionExecutorService,
                { provide: ConnectorRegistry, useValue: fakeRegistry(storage) },
                { provide: ConnectionTypeResolver, useValue: types },
                { provide: DialogService, useValue: dialogService },
                { provide: LayoutService, useValue: layoutService },
                { provide: AnalyticsService, useValue: analytics },
                { provide: MessageService, useValue: messageService },
                { provide: ConfirmationService, useValue: confirmationService },
                { provide: BucketSearchService, useValue: bucketSearch },
                ActionOverlayService,
                WritePreflightService,
                UndoService,
                { provide: ConflictPromptService, useValue: prompt },
                { provide: DynamicS3ConnectionService, useValue: connections },
                { provide: PAGE_FLUSH_MS, useValue: FLUSH_MS },
            ],
        });
        service = TestBed.inject(FileUploadActionExecutorService);
        overlay = TestBed.inject(ActionOverlayService);
    });

    /** The UploadProgressData instance the executor handed to the dialog it opened. */
    function progressData(): UploadProgressData {
        return (vi.mocked(dialogService.open).mock.lastCall[1].data as any).uploadProgressData;
    }

    function completeAnUpload(storageDescriptor: any): void {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
        service.upload(new FilesUploadDescriptor(storageDescriptor, '', [{ relativePath: '', file: fileOfSize('a.txt', 10) }] as any));
    }

    // 'bottom-center' is not a PrimeNG position: an unmatched value leaves the mask
    // centred on both axes, so the panel floats mid-screen on a phone.
    it('docks the panel at the bottom on mobile', () => {
        layoutService.isMobile.mockReturnValue(true);

        service.upload(descriptorFor('a.txt'));

        expect(vi.mocked(dialogService.open).mock.lastCall[1].position).toBe('bottom');
    });

    it('opens the panel without taking focus', () => {
        service.upload(descriptorFor('a.txt'));

        expect(vi.mocked(dialogService.open).mock.lastCall[1].focusOnShow).toBe(false);
    });

    it('stamps the storage the upload went to', () => {
        const seen: any[] = [];
        service.result$.subscribe(r => seen.push(r));

        completeAnUpload({ connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' });

        expect(seen.length).toBe(1);
        expect(seen[0].storage).toEqual({ connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' });
    });

    it('invalidates the search cache for the bucket written to', () => {
        completeAnUpload({ connectionId: 'c1', rootId: 'b1' });

        expect(bucketSearch.invalidate).toHaveBeenCalledWith('c1', 'b1');
    });

    it('marks a nested upload as creating a folder', () => {
        const changes: ExplorerChange[] = [];
        service.changes$.subscribe(c => changes.push(c));
        storage.upload.mockImplementation((_s: unknown, f: UploadingFile) => completed(f));

        service.upload(new FilesUploadDescriptor({ connectionId: 'c1', rootId: 'b1' } as any, 'X/', [{ relativePath: 'sub/dir/f.txt', file: fileOfSize('f.txt', 10) }] as any));

        // The entry that appeared in X/ is the FOLDER sub, though a file was uploaded.
        expect(changes[0]).toEqual(expect.objectContaining({
            parentId: 'X/', entryIsFolder: true,
        }));
    });

    it('also names the folder a nested file landed in', () => {
        const changes: ExplorerChange[] = [];
        service.changes$.subscribe(c => changes.push(c));
        storage.upload.mockImplementation((_s: unknown, f: UploadingFile) => completed(f));

        service.upload(new FilesUploadDescriptor({ connectionId: 'c1', rootId: 'b1' } as any, 'X/', [{ relativePath: 'sub/dir/f.txt', file: fileOfSize('f.txt', 10) }] as any));

        expect(changes.length).toBe(2);
        expect(changes[1]).toEqual(expect.objectContaining({
            parentId: 'X/sub/dir/', entryIsFolder: false,
        }));
        expect(changes[1].entry.row).toEqual(expect.objectContaining({
            id: 'X/sub/dir/f.txt', name: 'f.txt', isFolder: false,
        }));
    });

    it('marks a flat upload as adding a file, not a folder', () => {
        const changes: ExplorerChange[] = [];
        service.changes$.subscribe(c => changes.push(c));

        completeAnUpload({ connectionId: 'c1', rootId: 'b1' });

        expect(changes).toEqual([expect.objectContaining({ parentId: '', entryIsFolder: false })]);
    });

    // The reported bug: the outer subscribe had no error handler, so the first
    // failure tore down the subscription to uploadRequests$ and every later upload
    // silently did nothing.
    it('keeps uploading after a failure', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => file.fileHandle.file.name === 'bad.txt'
            ? throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' }))
            : completed(file));
        const uploaded: string[] = [];
        service.result$.subscribe(object => uploaded.push(object.key));

        service.upload(descriptorFor('bad.txt'));
        service.upload(descriptorFor('good.txt'));

        expect(uploaded).toEqual(['good.txt']);
    });

    it('does not drop the rest of a batch when one file fails', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => file.fileHandle.file.name === 'bad.txt'
            ? throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' }))
            : completed(file));
        const uploaded: string[] = [];
        service.result$.subscribe(object => uploaded.push(object.key));

        const batch = new FilesUploadDescriptor({ connectionId: 'c1', rootId: 'b1' } as any, '', [
            { relativePath: '', file: fileOfSize('bad.txt', 10) },
            { relativePath: '', file: fileOfSize('after.txt', 10) },
        ] as any);
        service.upload(batch);

        expect(uploaded).toEqual(['after.txt']);
    });

    // The connector caches what a batch holds, so a settled batch must release it.
    // Without an explicit release, every upload gesture leaves a live client -- with
    // its middleware stack, resolved config and HTTP handler -- retained for the rest
    // of the session.
    // A single device PUT gives no reading before it lands; without this its row sits under
    // Queued for the whole upload.
    it('marks a file in progress as it is sent, before any reading', () => {
        storage.upload.mockReturnValue(new Subject<UploadOutcome>());

        service.upload(descriptorFor('a.txt'));

        const row = progressData().filesProgress[0];
        expect(row.started).toBe(true);
        expect(row.measured).toBe(false);
    });

    describe('several files at once', () => {
        const SMALL = 10;
        const LARGE = MULTIPART_THRESHOLD_BYTES + 1;

        /** Each upload stays open until the test settles it; tracks which are running. */
        function holdUploads(): {
            running: string[];
            settle: (name: string) => void;
        } {
            const running: string[] = [];
            const held = new Map<string, {
                file: UploadingFile;
                outcome: Subject<UploadOutcome>;
            }>();
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => defer(() => {
                const name = file.fileHandle.file.name;
                const outcome = new Subject<UploadOutcome>();
                held.set(name, { file, outcome });
                running.push(name);
                return outcome.pipe(finalize(() => running.splice(running.indexOf(name), 1)));
            }));
            return {
                running,
                settle: name => {
                    const { file, outcome } = held.get(name)!;
                    outcome.next({ status: 'completed', uploadingFile: file } as UploadOutcome);
                    outcome.complete();
                },
            };
        }

        /** As S3 answers: four at once up to the multipart threshold, one above it. */
        const likeS3 = (_scope: any, file: UploadingFile) => file.fileHandle.file.size <= MULTIPART_THRESHOLD_BYTES ? 4 : 1;

        const named = (count: number, size: number, prefix = 'f'): [
            string,
            number
        ][] => Array.from({ length: count }, (_, i) => [`${prefix}${i}.txt`, size] as [
            string,
            number
        ]);

        it('runs as many small files as the connector allows, and starts the next as one lands', () => {
            storage.uploadConcurrency.mockReturnValue(4);
            const uploads = holdUploads();

            service.upload(batchOf(...named(6, SMALL)));

            expect(uploads.running).toEqual(['f0.txt', 'f1.txt', 'f2.txt', 'f3.txt']);
            uploads.settle('f1.txt');
            expect(uploads.running).toEqual(['f0.txt', 'f2.txt', 'f3.txt', 'f4.txt']);
        });

        it('keeps a connector that does not say strictly one at a time, large files included', () => {
            storage.uploadConcurrency.mockReturnValue(undefined as unknown as number);
            const uploads = holdUploads();

            service.upload(batchOf(['small.txt', SMALL], ['big.iso', LARGE]));

            expect(uploads.running).toEqual(['small.txt']);
            uploads.settle('small.txt');
            expect(uploads.running).toEqual(['big.iso']);
        });

        it('keeps uploading when the connector cannot say how many it takes', () => {
            storage.uploadConcurrency.mockImplementation(() => {
                throw new Error('broken');
            });
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const uploads = holdUploads();

            service.upload(batchOf(...named(2, SMALL)));
            expect(uploads.running).toEqual(['f0.txt']);
            uploads.settle('f0.txt');

            expect(uploads.running).toEqual(['f1.txt']);
        });

        it('runs files the connector takes one at a time beside the ones it takes several of', () => {
            storage.uploadConcurrency.mockImplementation(likeS3);
            const uploads = holdUploads();

            service.upload(batchOf(...named(2, LARGE, 'big'), ...named(2, SMALL)));

            expect(uploads.running).toEqual(['big0.txt', 'f0.txt', 'f1.txt']);
            uploads.settle('big0.txt');
            expect(uploads.running).toContain('big1.txt');
        });

        it('does not hold one connection\'s files behind another\'s', () => {
            storage.uploadConcurrency.mockImplementation((scope: any) => scope.connectionId === 'serial' ? 1 : 4);
            const uploads = holdUploads();
            const onConnection = (connectionId: string, ...names: string[]) => new FilesUploadDescriptor({ connectionId, rootId: 'b1' } as any, '', names.map(name => ({ relativePath: '', file: fileOfSize(name, SMALL) })) as any);

            service.upload(onConnection('serial', 's0.txt', 's1.txt'));
            service.upload(onConnection('parallel', 'p0.txt', 'p1.txt'));

            expect(uploads.running).toEqual(['s0.txt', 'p0.txt', 'p1.txt']);
        });

        it('stops every upload in flight when cancelled, and sends nothing queued', () => {
            storage.uploadConcurrency.mockReturnValue(4);
            const uploads = holdUploads();

            service.upload(batchOf(...named(6, SMALL)));
            service.cancelUploads();

            expect(uploads.running).toEqual([]);
            expect(storage.upload).toHaveBeenCalledTimes(4);
        });
    });

    describe('a declined host permission', () => {
        const declineHost = () => storage.upload.mockImplementation(() => throwError(() => new HostGrantDeniedError('s3.example.com')));
        const failedCodes = () => progressData().filesProgress.map(row => row.failed);

        it('fails the rest of the batch without asking again', () => {
            storage.uploadConcurrency.mockReturnValue(4);
            declineHost();

            service.upload(batchOf(...Array.from({ length: 10 }, (_, i) => [`f${i}.txt`, 10] as [
                string,
                number
            ])));

            expect(storage.upload).toHaveBeenCalledTimes(1);
            expect(failedCodes().every(failed => failed)).toBe(true);
            expect(progressData().filesProgress.every(row => /Allow access/.test(row.errorMessage))).toBe(true);
        });

        it('asks again for a new upload', () => {
            declineHost();
            service.upload(batchOf(['a.txt', 10], ['b.txt', 10]));
            expect(storage.upload).toHaveBeenCalledTimes(1);

            service.upload(descriptorFor('c.txt'));

            expect(storage.upload).toHaveBeenCalledTimes(2);
        });

        it('still sends the batch to a connection whose host was not declined', () => {
            storage.upload.mockImplementation((scope: any, file: UploadingFile) => scope.connectionId === 'declined'
                ? throwError(() => new HostGrantDeniedError('s3.example.com'))
                : completed(file));
            const onConnection = (connectionId: string, ...names: string[]) => new FilesUploadDescriptor({ connectionId, rootId: 'b1' } as any, '', names.map(name => ({ relativePath: '', file: fileOfSize(name, 10) })) as any);

            service.upload(onConnection('declined', 'a.txt', 'b.txt'));
            service.upload(onConnection('granted', 'c.txt', 'd.txt'));

            expect(vi.mocked(storage.upload).mock.calls.map(([scope]) => scope.connectionId))
                .toEqual(['declined', 'granted', 'granted']);
        });
    });

    describe('a newer file for the same destination', () => {
        /** Each upload stays open until settled; `sent` lists every file sent, in order. */
        function holdEach(): {
            sent: UploadingFile[];
            open: UploadingFile[];
            settle: (file: UploadingFile) => void;
        } {
            const sent: UploadingFile[] = [];
            const open: UploadingFile[] = [];
            const outcomes = new Map<UploadingFile, Subject<UploadOutcome>>();
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => defer(() => {
                const outcome = new Subject<UploadOutcome>();
                outcomes.set(file, outcome);
                sent.push(file);
                open.push(file);
                return outcome.pipe(finalize(() => open.splice(open.indexOf(file), 1)));
            }));
            return {
                sent, open,
                settle: file => {
                    outcomes.get(file)!.next({ status: 'completed', uploadingFile: file } as UploadOutcome);
                    outcomes.get(file)!.complete();
                },
            };
        }

        const rowFor = (file: UploadingFile) => progressData().filesProgress.find(row => row.uploadingFile === file)!;

        it('lets an older file that is already uploading finish, then sends the newer', () => {
            storage.uploadConcurrency.mockReturnValue(4);
            const uploads = holdEach();
            const uploaded: string[] = [];
            service.result$.subscribe(object => uploaded.push(object.key));

            service.upload(descriptorFor('report.txt'));
            const older = uploads.sent[0];
            service.upload(descriptorFor('report.txt'));

            // Stopping the browser's side would not stop a PUT the server already has.
            expect(uploads.sent).toEqual([older]);
            uploads.settle(older);
            const newer = uploads.sent[1];
            expect(newer).toBeDefined();
            uploads.settle(newer);

            expect(uploaded).toEqual(['report.txt', 'report.txt']);
            expect(rowFor(older).succeeded).toBe(true);
            expect(rowFor(newer).succeeded).toBe(true);
        });

        it('replaces a newer file still waiting when a third arrives, and sends only the last', () => {
            storage.uploadConcurrency.mockReturnValue(4);
            const uploads = holdEach();

            service.upload(descriptorFor('report.txt'));
            service.upload(descriptorFor('report.txt'));
            service.upload(descriptorFor('report.txt'));
            uploads.settle(uploads.sent[0]);

            expect(uploads.sent.length).toBe(2);
            expect(progressData().filesProgress.filter(row => row.skipped).length).toBe(1);
            expect(rowFor(uploads.sent[1]).skipped).toBe(false);
        });

        it('never sends an older file still waiting its turn', () => {
            const uploads = holdEach();

            service.upload(batchOf(['first.txt', 10], ['report.txt', 10]));
            service.upload(descriptorFor('report.txt'));
            expect(uploads.sent.map(file => file.fileHandle.file.name)).toEqual(['first.txt']);
            uploads.settle(uploads.sent[0]);

            expect(uploads.sent.length).toBe(2);
            const newer = uploads.sent[1];
            expect(newer.key).toBe('report.txt');
            expect(progressData().filesProgress.filter(row => row.skipped).map(row => row.name)).toEqual(['report.txt']);
            expect(rowFor(newer).skipped).toBe(false);
        });

        it('leaves files for other destinations alone', () => {
            storage.uploadConcurrency.mockReturnValue(4);
            const uploads = holdEach();

            service.upload(descriptorFor('a.txt'));
            service.upload(descriptorFor('b.txt'));

            expect(uploads.open.map(file => file.key)).toEqual(['a.txt', 'b.txt']);
            expect(progressData().filesProgress.some(row => row.skipped)).toBe(false);
        });

        it('counts a replaced file as neither uploaded nor failed', () => {
            const uploads = holdEach();

            service.upload(batchOf(['first.txt', 10], ['report.txt', 10]));
            service.upload(descriptorFor('report.txt'));
            uploads.settle(uploads.sent[0]);
            uploads.settle(uploads.sent[1]);

            const overall = progressData().overallProgress();
            expect(overall.completed).toBe(2);
            expect(overall.failed).toBe(0);
            expect(overall.skipped).toBe(1);
            expect(messageService.add).not.toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
        });
    });

    it('releases the batch S3 client once the batch settles', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

        service.upload(descriptorFor('a.txt'));

        const batchId = (vi.mocked(storage.upload).mock.lastCall[1] as UploadingFile).batchId;
        expect(storage.releaseBatch).toHaveBeenCalledTimes(1);
        expect(storage.releaseBatch).toHaveBeenCalledWith(batchId);
    });

    // cancelUploads() leaves rows pending on purpose, so batchSettled$ never fires for a
    // stopped batch -- releaseBatch alone would never reach it and the client would
    // outlive the panel for the rest of the session.
    // The memo the connector clears inside releaseAll is guarded in s3.connector.spec.
    it('releases every cached client when the panel closes', () => {
        const uploadEvents$ = new Subject<UploadOutcome>();
        storage.upload.mockReturnValue(uploadEvents$.asObservable());

        service.upload(descriptorFor('slow.txt'));
        expect(storage.releaseBatch).not.toHaveBeenCalled();

        dialogOnClose.next(null);

        expect(storage.releaseAll).toHaveBeenCalled();
    });

    it('reports a failed batch with one error toast', () => {
        storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));

        service.upload(descriptorFor('bad.txt'));

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'error',
            summary: '1 of 1 files failed to upload',
        }));
    });

    it('stays quiet when a batch succeeds first time', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

        service.upload(descriptorFor('good.txt'));

        expect(messageService.add).not.toHaveBeenCalled();
    });

    it('tracks the failure reason', () => {
        storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));

        service.upload(descriptorFor('bad.txt'));

        expect(analytics.trackFileUploadFailed).toHaveBeenCalledWith(expect.objectContaining({ code: 'SERVER', httpStatus: 500 }), expect.anything());
    });

    describe('upload telemetry', () => {
        const MB = 1024 ** 2;

        function failing(error: unknown = new HttpErrorResponse({ status: 0 })) {
            return throwError(() => error);
        }

        it('reports a failed single PUT with its shape, connection and provider', () => {
            storage.upload.mockReturnValue(failing());

            service.upload(descriptorFor('bad.bin', 6 * MB));

            expect(analytics.trackFileUploadFailed).toHaveBeenCalledTimes(1);

            expect(analytics.trackFileUploadFailed).toHaveBeenCalledWith(expect.objectContaining({ code: 'NETWORK' }), { sizeBytes: 6 * MB, multipart: false, connectionType: ConnectionTypeEnum.cloud,
                partsDone: 0, partsTotal: 1, elapsedMs: expect.any(Number) as any, provider: 'r2' });
            expect(connections.getConnection).toHaveBeenCalledTimes(1);
            expect(connections.getConnection).toHaveBeenCalledWith('c1');
        });

        it('reports how many parts a failed multipart upload landed', () => {
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => {
                file.parts = { done: 2, total: 5 };
                return failing();
            });

            service.upload(descriptorFor('big.bin', 150 * MB));

            expect(analytics.trackFileUploadFailed).toHaveBeenCalledTimes(1);

            expect(analytics.trackFileUploadFailed).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ multipart: true, partsDone: 2, partsTotal: 5 }));
        });

        it('reports a failure the connector turned into an error row', () => {
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => of({
                status: 'error', uploadingFile: file, uploadError: { code: 'ACCESS_DENIED', message: '', retryable: false },
            } as UploadOutcome));

            service.upload(descriptorFor('denied.txt'));

            expect(analytics.trackFileUploadFailed).toHaveBeenCalledTimes(1);

            expect(analytics.trackFileUploadFailed).toHaveBeenCalledWith(expect.objectContaining({ code: 'ACCESS_DENIED' }), expect.objectContaining({ sizeBytes: 10 }));
        });

        it('measures the time from the start of the attempt to its failure', () => {
            vi.useFakeTimers();
            try {
                vi.setSystemTime(new Date(0));
                const failure = new Subject<UploadOutcome>();
                storage.upload.mockReturnValue(failure);
                service.upload(descriptorFor('slow.bin'));

                vi.advanceTimersByTime(42_000);
                failure.error(new HttpErrorResponse({ status: 0 }));

                expect(vi.mocked(analytics.trackFileUploadFailed).mock.lastCall[1].elapsedMs).toBe(42_000);
            }
            finally {
                vi.useRealTimers();
            }
        });

        it('starts a retried file\'s tally over', () => {
            let attempt = 0;
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => {
                if (++attempt === 1) {
                    file.parts = { done: 1, total: 4 };
                }
                return failing();
            });
            service.upload(descriptorFor('flaky.bin', 150 * MB));

            progressData().retryAllFailed();

            expect(vi.mocked(analytics.trackFileUploadFailed).mock.lastCall[1])
                .toEqual(expect.objectContaining({ multipart: false, partsDone: 0, partsTotal: 1 }));
        });

        it('asks for a connection\'s provider once while the panel is open', () => {
            storage.upload.mockReturnValue(failing());

            service.upload(batchOf(['a.bin', 10], ['b.bin', 10]));

            expect(analytics.trackFileUploadFailed).toHaveBeenCalledTimes(2);
            expect(connections.getConnection).toHaveBeenCalledTimes(1);

            dialogOnClose.next(undefined);
            service.upload(descriptorFor('c.bin'));
            expect(connections.getConnection).toHaveBeenCalledTimes(2);
        });

        it('sends no provider when the connection cannot be read, and does not ask again', () => {
            connections.getConnection.mockReturnValue(throwError(() => new Error('offline')));
            storage.upload.mockReturnValue(failing());

            service.upload(batchOf(['a.bin', 10], ['b.bin', 10]));

            expect(vi.mocked(analytics.trackFileUploadFailed).mock.lastCall[1].provider).toBeUndefined();
            expect(connections.getConnection).toHaveBeenCalledTimes(1);
        });

        it('looks up no provider for a connector other than S3', () => {
            storage.upload.mockReturnValue(failing());

            service.upload(new FilesUploadDescriptor({ connectionId: 'w1', rootId: 'dav', connector: 'webdav' } as any, '', [{ relativePath: '', file: fileOfSize('a.txt', 10) }] as any));

            expect(connections.getConnection).not.toHaveBeenCalled();
            expect(vi.mocked(analytics.trackFileUploadFailed).mock.lastCall[1].provider).toBeUndefined();
        });

        it('reports no connection type it could not read', () => {
            types.typeOf.mockReturnValue(throwError(() => new Error('storage')));

            service.upload(descriptorFor('a.txt'));

            expect(vi.mocked(analytics.trackFileUploadFailed).mock.lastCall[1].connectionType).toBeUndefined();
        });

        it('reports every completed file with its size bucket, multipart flag and provider', () => {
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => {
                if (file.fileHandle.file.size > 100 * MB) {
                    file.parts = { done: 4, total: 4 };
                }
                return completed(file);
            });

            service.upload(batchOf(['small.txt', 10], ['big.bin', 150 * MB]));

            expect(vi.mocked(analytics.trackUploadCompleted).mock.calls).toEqual([
                [{ sizeBytes: 10, multipart: false, connectionType: ConnectionTypeEnum.cloud, provider: 'r2' }],
                [{ sizeBytes: 150 * MB, multipart: true, connectionType: ConnectionTypeEnum.cloud, provider: 'r2' }],
            ]);
            expect(analytics.trackFileUploadFailed).not.toHaveBeenCalled();
        });

        it('keeps uploading when reporting a file throws', () => {
            analytics.trackUploadCompleted.mockImplementation(() => {
                throw new Error('storage denied');
            });
            const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
            const seen: unknown[] = [];
            service.result$.subscribe(r => seen.push(r));

            service.upload(batchOf(['a.txt', 10], ['b.txt', 10]));

            expect(seen.length).toBe(2);
            expect(logged).toHaveBeenCalledWith('Upload analytics failed', expect.any(Error));
        });

        it('contains a report that throws once a slow provider lookup answers', () => {
            const record = new Subject<any>();
            connections.getConnection.mockReturnValue(record);
            analytics.trackFileUploadFailed.mockImplementation(() => {
                throw new Error('storage denied');
            });
            const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            storage.upload.mockReturnValue(failing());

            service.upload(descriptorFor('a.bin'));
            record.next({ serviceEndpoint: 'https://acct.r2.cloudflarestorage.com' });

            expect(logged).toHaveBeenCalledWith('Upload analytics failed', expect.any(Error));
        });

        it('asks for the provider when the batch is queued, before any file finishes', () => {
            storage.upload.mockReturnValue(NEVER);

            service.upload(descriptorFor('a.bin'));

            expect(connections.getConnection).toHaveBeenCalledTimes(1);

            expect(connections.getConnection).toHaveBeenCalledWith('c1');
        });

        // A failure on a dead network would otherwise wait for the backend's retries, and be lost
        // if the page closed first.
        it('reports a failure without its provider when the lookup does not answer in time', fakeAsync(() => {
            connections.getConnection.mockReturnValue(NEVER);
            storage.upload.mockReturnValue(failing());

            service.upload(descriptorFor('a.bin'));
            tick(2999);
            expect(analytics.trackFileUploadFailed).not.toHaveBeenCalled();

            tick(1);
            expect(analytics.trackFileUploadFailed).toHaveBeenCalledTimes(1);
            expect(analytics.trackFileUploadFailed).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: undefined, partsTotal: 1 }));
        }));
    });

    // Above 5 GiB is no longer a rejection — it is the multipart path, which the upload
    // service selects internally. The executor's job is only to let it through.
    it('routes a file over 5 GiB in web mode to the upload service', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

        service.upload(descriptorFor('huge.bin', MAX_SINGLE_PUT_BYTES + 1));

        expect(storage.upload).toHaveBeenCalled();
        expect(analytics.trackFileUploadFailed).not.toHaveBeenCalled();
    });

    it('fails a file over S3\'s 5 TiB object ceiling without issuing a request', () => {
        service.upload(descriptorFor('absurd.bin', MAX_MULTIPART_BYTES + 1));

        expect(storage.upload).not.toHaveBeenCalled();
        expect(analytics.trackFileUploadFailed).toHaveBeenCalledWith(expect.objectContaining({ code: 'TOO_LARGE' }), expect.anything());
    });

    it('lets a file over the ceiling through to the SDK for a connection this device holds', () => {
        types.typeOf.mockReturnValue(of(ConnectionTypeEnum.local));
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

        service.upload(descriptorFor('absurd.bin', MAX_MULTIPART_BYTES + 1));

        expect(types.typeOf).toHaveBeenCalledWith('c1');
        expect(storage.upload).toHaveBeenCalled();
        expect(analytics.trackFileUploadFailed).not.toHaveBeenCalled();
    });

    it('uploads a file at exactly the 5 GiB ceiling', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

        service.upload(descriptorFor('exactly.bin', MAX_SINGLE_PUT_BYTES));

        expect(storage.upload).toHaveBeenCalled();
    });

    // The dialog is non-modal and its onClose handler calls uploadProgressData.reset()
    // unconditionally, with nothing cancelling the in-flight upload. A late event for
    // the now-cleared row must be ignored, not throw - a throw inside the executor's
    // tap() kills fileQueue$'s subscription, which is the same "every later upload is
    // a no-op" bug this file exists to fix, reached through a different door.
    describe('closing the progress dialog mid-upload', () => {
        it('ignores a late reading for the cleared row and keeps uploading', () => {
            const uploadEvents$ = new Subject<UploadOutcome>();
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => file.fileHandle.file.name === 'slow.txt' ? uploadEvents$.asObservable() : completed(file));
            const uploaded: string[] = [];
            service.result$.subscribe(object => uploaded.push(object.key));

            service.upload(descriptorFor('slow.txt'));
            const onProgress = vi.mocked(storage.upload).mock.lastCall[2];

            dialogOnClose.next(null); // user closes the dialog -> uploadProgressData.reset()
            onProgress(1, 10);
            uploadEvents$.complete(); // frees the lane's only slot

            service.upload(descriptorFor('good.txt'));

            expect(uploaded).toEqual(['good.txt']);
        });

        it('ignores a late "completed" event for the cleared row and keeps uploading', () => {
            const uploadEvents$ = new Subject<UploadOutcome>();
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => file.fileHandle.file.name === 'slow.txt' ? uploadEvents$.asObservable() : completed(file));
            const uploaded: string[] = [];
            service.result$.subscribe(object => uploaded.push(object.key));

            service.upload(descriptorFor('slow.txt'));
            const slowFile = vi.mocked(storage.upload).mock.lastCall[1] as UploadingFile;

            dialogOnClose.next(null); // user closes the dialog -> uploadProgressData.reset()
            uploadEvents$.next({ status: 'completed', uploadingFile: slowFile } as UploadOutcome);
            uploadEvents$.complete();

            service.upload(descriptorFor('good.txt'));

            // slow.txt still legitimately finished, so result$ carries it too; the point
            // of this test is that good.txt ALSO arrives, proving the queue survived.
            expect(uploaded).toEqual(['slow.txt', 'good.txt']);
        });
    });

    // preflight() and selectUploadingMethodAndUpload() run synchronously, before any
    // Observable exists. A synchronous throw from either (as opposed to a rejected
    // Observable) must still be caught, or it escapes catchError entirely and kills
    // fileQueue$'s subscription the same way an unhandled Observable error would.
    it('recovers when the upload call throws synchronously instead of returning a rejected observable', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => {
            if (file.fileHandle.file.name === 'bad.txt') {
                throw new HttpErrorResponse({ status: 500, statusText: 'Server Error' });
            }
            return completed(file);
        });
        const uploaded: string[] = [];
        service.result$.subscribe(object => uploaded.push(object.key));

        service.upload(descriptorFor('bad.txt'));
        service.upload(descriptorFor('good.txt'));

        expect(uploaded).toEqual(['good.txt']);
    });

    // The batch-stage pipeline (uploadRequests$) calls uploadProgressData.add() and
    // showProgress() synchronously in a map(); a throw there kills uploadRequests$
    // itself - the original failure mode, reached through a different entry point.
    it('keeps accepting uploads when opening the progress dialog throws', () => {
        dialogService.open.mockImplementation(() => { throw new Error('DialogService.open boom'); });
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
        const uploaded: string[] = [];
        service.result$.subscribe(object => uploaded.push(object.key));

        service.upload(descriptorFor('first.txt'));
        service.upload(descriptorFor('second.txt'));

        expect(uploaded).toEqual(['first.txt', 'second.txt']);
    });

    it('maps a settled batch onto one upload_batch event', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => file.key === 'bad.txt'
            ? throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' }))
            : completed(file));
        service.upload(batchOf(['a.txt', 10], ['b.txt', 20], ['bad.txt', 30]));
        expect(analytics.trackUploadBatch).toHaveBeenCalledTimes(1);
        expect(analytics.trackUploadBatch).toHaveBeenCalledWith({ fileCount: 2, failedCount: 1, totalBytes: 30, retried: false }, undefined);
        analytics.trackUploadBatch.mockClear();

        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
        progressData().retryAllFailed();

        expect(analytics.trackUploadBatch).toHaveBeenCalledTimes(1);

        expect(analytics.trackUploadBatch).toHaveBeenCalledWith({ fileCount: 1, failedCount: 0, totalBytes: 30, retried: true }, undefined);
    });

    // A retry settles the batch again after its scope was released: the connector must outlive it.
    it('names the batch\'s connector, on the first settle and on a retry', () => {
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => file.key === 'bad.txt'
            ? throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' }))
            : completed(file));
        const batch = batchOf(['a.txt', 10], ['bad.txt', 30]);
        batch.storageDescriptor.connector = 'webdav';
        service.upload(batch);
        expect(vi.mocked(analytics.trackUploadBatch).mock.lastCall[1]).toBe('webdav');

        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
        progressData().retryAllFailed();

        expect(analytics.trackUploadBatch).toHaveBeenCalledTimes(2);
        expect(vi.mocked(analytics.trackUploadBatch).mock.lastCall[1]).toBe('webdav');
    });

    it('reports a batch that failed outright with no files and no bytes', () => {
        storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));

        service.upload(descriptorFor('bad.txt', 10));

        expect(analytics.trackUploadBatch).toHaveBeenCalledTimes(1);

        expect(analytics.trackUploadBatch).toHaveBeenCalledWith({ fileCount: 0, failedCount: 1, totalBytes: 0, retried: false }, undefined);
    });

    it('reports what a stopped batch had completed when the panel closes', () => {
        const inFlight = new Subject<UploadOutcome>();
        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => file.key === 'slow.txt' ? inFlight.asObservable() : completed(file));
        service.upload(batchOf(['done.txt', 10], ['slow.txt', 20]));
        expect(analytics.trackUploadBatch).not.toHaveBeenCalled();

        dialogOnClose.next(null);

        expect(analytics.trackUploadBatch).toHaveBeenCalledTimes(1);

        expect(analytics.trackUploadBatch).toHaveBeenCalledWith({ fileCount: 1, failedCount: 0, totalBytes: 10, retried: false }, undefined);
    });

    it('contains an analytics throw: announces, releases, and logs instead of surfacing it', () => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        analytics.trackUploadBatch.mockImplementation(() => {
            throw new Error('storage denied');
        });
        storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));

        service.upload(descriptorFor('bad.txt'));

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
        expect(storage.releaseBatch).toHaveBeenCalled();
        expect(logged).toHaveBeenCalledWith('Upload analytics failed', expect.any(Error));
    });

    // Coverage gap: no executor-level test exercised the retry re-entry path before.
    it('re-uploads files queued via retryRequests$ (the dialog\'s "Retry failed" action)', () => {
        storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));
        const uploaded: string[] = [];
        service.result$.subscribe(object => uploaded.push(object.key));

        service.upload(descriptorFor('retry-me.txt'));
        expect(uploaded).toEqual([]);

        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
        progressData().retryAllFailed();

        expect(uploaded).toEqual(['retry-me.txt']);
    });

    it('shows a success toast when a retried batch settles clean', () => {
        storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));

        service.upload(descriptorFor('retry-me.txt'));
        messageService.add.mockClear(); // drop the initial failure toast

        storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
        progressData().retryAllFailed();

        expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'success',
            summary: 'All 1 files uploaded',
        }));
    });

    describe('telling the connector what is queued', () => {
        it('hands it a batch\'s files in the order they will be sent, before the first is sent', () => {
            const told: string[][] = [];
            storage.uploadsQueued.mockImplementation((_scope, files) => told.push(files.map(file => file.key)));
            // Read inside the fake but asserted below: the executor catches what a fake throws.
            const toldBeforeSending: number[] = [];
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => {
                toldBeforeSending.push(told.length);
                return completed(file);
            });

            service.upload(batchOf(['a.txt', 10], ['b.txt', 10], ['c.txt', 10]));

            expect(told).toEqual([['a.txt', 'b.txt', 'c.txt']]);
            expect(toldBeforeSending, 'told before sending').toEqual([1, 1, 1]);
        });

        it('hands it the files of a retry too', () => {
            storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));
            service.upload(batchOf(['a.txt', 10], ['b.txt', 10]));
            storage.uploadsQueued.mockClear();
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

            progressData().retryAllFailed();

            expect(vi.mocked(storage.uploadsQueued).mock.calls.map(([, files]) => files.map(file => file.key)))
                .toEqual([['a.txt', 'b.txt']]);
        });

        it('releases what a retry made once the retried batch settles, not only when the panel closes', () => {
            storage.upload.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));
            service.upload(batchOf(['a.txt', 10]));
            const batchId = vi.mocked(storage.releaseBatch).mock.lastCall[0];
            storage.releaseBatch.mockClear();
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

            progressData().retryAllFailed();

            expect(storage.releaseBatch).toHaveBeenCalledTimes(1);

            expect(storage.releaseBatch).toHaveBeenCalledWith(batchId);
        });

        it('still uploads when the connector throws on being told', () => {
            storage.uploadsQueued.mockImplementation(() => {
                throw new Error('broken');
            });
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const uploaded: string[] = [];
            service.result$.subscribe(object => uploaded.push(object.key));
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));

            service.upload(descriptorFor('a.txt'));
            service.upload(descriptorFor('b.txt'));

            expect(uploaded).toEqual(['a.txt', 'b.txt']);
        });
    });

    describe('requestClose', () => {
        /** Runs whichever callback the service handed to ConfirmationService. */
        const respond = (choice: 'accept' | 'reject') => vi.mocked(confirmationService.confirm).mock.lastCall[0][choice]!();

        /** Starts an upload that never settles, so the panel stays pending. */
        const startStalledUpload = (name = 'a.txt') => {
            storage.upload.mockReturnValue(new Observable<UploadOutcome>(() => () => { }));
            service.upload(descriptorFor(name));
        };

        it('closes without asking once nothing is pending', () => {
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
            service.upload(descriptorFor('a.txt'));

            service.requestClose();

            expect(confirmationService.confirm).not.toHaveBeenCalled();
            expect(dialogClose).toHaveBeenCalled();
        });

        it('asks for confirmation while an upload is pending', () => {
            startStalledUpload();

            service.requestClose();

            expect(confirmationService.confirm).toHaveBeenCalled();
            expect(dialogClose).not.toHaveBeenCalled();
        });

        it('defaults focus to Keep uploading so a reflexive Enter cannot cancel', () => {
            startStalledUpload();

            service.requestClose();

            expect(confirmationService.confirm).toHaveBeenCalledWith(expect.objectContaining({ defaultFocus: 'reject' }));
        });

        it('keeps the panel and the queue when the user declines', () => {
            startStalledUpload();
            service.requestClose();

            respond('reject');

            expect(dialogClose).not.toHaveBeenCalled();
            expect(progressData().hasPendingUploads()).toBe(true);
        });

        it('aborts, closes and reports counts when the user confirms', () => {
            let tornDown = false;
            storage.upload.mockReturnValue(new Observable<UploadOutcome>(() => () => { tornDown = true; }));
            service.upload(descriptorFor('a.txt'));
            service.requestClose();

            respond('accept');

            expect(tornDown).toBe(true);
            expect(dialogClose).toHaveBeenCalled();
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
                severity: 'info',
                summary: 'Upload stopped — 0 of 1 files uploaded',
            }));
        });

        it('does not claim it stopped anything when the queue drained while the prompt was open', () => {
            const events = new Subject<UploadOutcome>();
            let queued: UploadingFile;
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => {
                queued = file;
                return events.asObservable();
            });
            service.upload(descriptorFor('a.txt'));
            service.requestClose();

            // The pipeline keeps running while the user decides.
            events.next({ status: 'completed', uploadingFile: queued! });
            respond('accept');

            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({
                summary: 'Upload finished — 1 of 1 files uploaded',
            }));
        });

        // The component's topmost-overlay check already decided Esc was meant for us,
        // so an unrelated open overlay must not suppress the prompt.
        it('asks even while another overlay is on top', () => {
            startStalledUpload();
            overlay.markOpen();

            service.requestClose();

            expect(confirmationService.confirm).toHaveBeenCalled();
        });

        // A confirmation can be abandoned unanswered (PrimeNG drops the callbacks if
        // its routed host is destroyed), so a later request must still be honoured.
        it('still prompts after an earlier confirmation was abandoned unanswered', () => {
            startStalledUpload();
            service.requestClose();
            expect(confirmationService.confirm).toHaveBeenCalledTimes(1);

            // Simulate the confirm host being destroyed: neither callback ever runs.
            service.requestClose();

            expect(confirmationService.confirm).toHaveBeenCalledTimes(2);
        });

        it('releases the overlay count whichever way the user answers', () => {
            startStalledUpload();

            service.requestClose();
            expect(overlay.count).toBe(1);
            respond('reject');
            expect(overlay.count).toBe(0);

            service.requestClose();
            respond('accept');
            expect(overlay.count).toBe(0);
        });

        it('still accepts a new upload after a cancellation', () => {
            startStalledUpload('a.txt');
            service.requestClose();
            respond('accept');

            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
            service.upload(descriptorFor('b.txt'));

            expect(storage.upload).toHaveBeenCalledTimes(2);
        });
    });

    describe('change detection', () => {
        let zone: NgZone;

        /** Lands on a later turn, outside the zone, like a connector's fetch. */
        function landsLater(file: UploadingFile): Observable<UploadOutcome> {
            return answersLater(zone, () => ({ status: 'completed', uploadingFile: file } as UploadOutcome));
        }

        function filesNamed(count: number): FilesUploadDescriptor {
            return batchOf(...Array.from({ length: count }, (_, i) => [`f${i}.txt`, 10] as [
                string,
                number
            ]));
        }

        /** Passes from the drop to the batch settling, with what the page was told. */
        async function passesFor(count: number): Promise<{
            passes: number;
            results: number;
            changesInZone: boolean[];
        }> {
            const changesInZone: boolean[] = [];
            let results = 0;
            const watching = [
                service.result$.subscribe(() => results++),
                service.changes$.subscribe(() => changesInZone.push(NgZone.isInAngularZone())),
            ];
            try {
                const passes = await ticksDuring(zone, async () => {
                    service.upload(filesNamed(count));
                    await firstValueFrom(progressData().batchSettled$);
                });
                return { passes, results, changesInZone };
            }
            finally {
                watching.forEach(subscription => subscription.unsubscribe());
            }
        }

        beforeEach(() => {
            zone = TestBed.inject(NgZone);
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => landsLater(file));
        });

        it('does not grow with the number of files', async () => {
            const few = await passesFor(5);
            dialogOnClose.next(undefined);
            const many = await passesFor(100);

            expect(many.results).toBe(100);
            // The first file draws as it lands, the rest with the batch: a bound, whatever the count.
            expect(few.passes).toBeLessThanOrEqual(4);
            expect(many.passes).toBeLessThanOrEqual(4);
        });

        it('tells the page inside the zone, all at once', async () => {
            const { changesInZone } = await passesFor(20);

            expect(changesInZone.length).toBe(20);
            expect(changesInZone).not.toContain(false);
        });

        it('shows a file that lands mid-batch within the flush interval', fakeAsync(() => {
            const finishes = new Subject<void>();
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => finishes.pipe(take(1), map(() => ({ status: 'completed', uploadingFile: file } as UploadOutcome))));
            const shown: string[] = [];
            service.result$.subscribe(object => shown.push(object.key));

            zone.run(() => service.upload(filesNamed(2)));
            finishes.next();

            expect(shown, 'kept for the next drawing').toEqual([]);
            tick(FLUSH_MS);
            expect(shown).toEqual(['f0.txt']);

            finishes.next();
            expect(shown, 'a settled batch is drawn at once').toEqual(['f0.txt', 'f1.txt']);
        }));

        it('starts each file outside the zone', async () => {
            const startedInZone: boolean[] = [];
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => {
                startedInZone.push(NgZone.isInAngularZone());
                return landsLater(file);
            });

            await passesFor(3);

            expect(startedInZone).toEqual([false, false, false]);
        });
    });

    describe('a name the folder already holds', () => {
        const scope = { connectionId: 'c1', rootId: 'b1' } as any;
        const existing = (...names: string[]) => storage.listItems.mockReturnValue(of({
            rows: names.map(name => ({ id: `docs/${name}`, parentId: 'docs/', name, displayPath: name, isFolder: false, extension: '' })),
        }));
        const upload = (...names: string[]) => service.upload(new FilesUploadDescriptor(scope, 'docs/', names.map(name => ({ relativePath: '', file: fileOfSize(name, 10) })) as any));
        const uploadedKeys = () => vi.mocked(storage.upload).mock.calls.map(([, file]) => file.key);

        beforeEach(() => {
            storage.upload.mockImplementation((_scope: any, file: UploadingFile) => completed(file));
        });

        it('uploads in the same tick when nothing is taken', () => {
            existing('other.txt');
            upload('a.txt');

            expect(prompt.ask).not.toHaveBeenCalled();
            expect(uploadedKeys()).toEqual(['docs/a.txt']);
        });

        it('uploads nothing and opens no panel when the user cancels', async () => {
            existing('a.txt');
            prompt.ask.mockResolvedValue(null);

            upload('a.txt', 'b.txt');
            await Promise.resolve();
            await Promise.resolve();

            expect(storage.upload).not.toHaveBeenCalled();
            expect(dialogService.open).not.toHaveBeenCalled();
        });

        it('leaves out a skipped file and says how many were skipped', async () => {
            existing('a.txt');
            prompt.ask.mockResolvedValue(new Map([['docs/a.txt', 'skip']]));

            upload('a.txt', 'b.txt');
            await new Promise(resolve => setTimeout(resolve));

            expect(uploadedKeys()).toEqual(['docs/b.txt']);
            expect(messageService.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Skipped 1 file already in docs' }));
        });

        it('uploads a kept copy under its new name, and shows that name', async () => {
            existing('a.txt');
            prompt.ask.mockResolvedValue(new Map([['docs/a.txt', 'keepBoth']]));

            upload('a.txt');
            await new Promise(resolve => setTimeout(resolve));

            expect(uploadedKeys()).toEqual(['docs/a (1).txt']);
            expect(vi.mocked(storage.upload).mock.lastCall[1].fileHandle.file.name).toBe('a (1).txt');
        });

        it('renames a file inside a dropped folder in place', async () => {
            storage.listItems.mockReturnValue(of({ rows: [
                    { id: 'docs/pics/', parentId: 'docs/', name: 'pics', displayPath: 'pics', isFolder: true, extension: '' },
                ] }));
            storage.listPaged.mockReturnValue(of({ files: [{ key: 'docs/pics/a.jpg', bucket: 'b1', size: 1, lastModified: '' }] }));
            prompt.ask.mockResolvedValue(new Map([['docs/pics/a.jpg', 'keepBoth']]));

            service.upload(new FilesUploadDescriptor(scope, 'docs/', [{ relativePath: 'pics/a.jpg', file: fileOfSize('a.jpg', 10) }] as any));
            await new Promise(resolve => setTimeout(resolve));

            expect(uploadedKeys()).toEqual(['docs/pics/a (1).jpg']);
        });
    });
});
