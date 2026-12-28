import { BatchSummary, UploadProgressData } from './UploadProgressData';
import { buildUploadError } from '../upload-error';
import { UploadingFile } from '../../../service/dto/uploading-file';

const BATCH = 'batch-1';

function uploadingFile(name: string, relativePath = '', batchId = BATCH, key?: string): UploadingFile {
    return {
        batchId,
        storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any,
        key: key ?? (relativePath || name),
        parentId: '',
        fileHandle: { relativePath, file: new File(['x'], name) },
    } as UploadingFile;
}

// File's size is read-only, so fake it rather than allocating bytes.
function sizedUploadingFile(name: string, size: number, relativePath = '', batchId = BATCH): UploadingFile {
    const file = uploadingFile(name, relativePath, batchId);
    Object.defineProperty(file.fileHandle.file, 'size', { value: size });
    return file;
}

describe('UploadProgressData', () => {
    let data: UploadProgressData;

    beforeEach(() => { data = new UploadProgressData(); });

    describe('a name already there', () => {
        it('offers the next free name, and Upload as sends the same file under it', () => {
            const file = uploadingFile('report.pdf', '', BATCH, 'drop/report.pdf');
            data.add([file]);
            const retried: UploadingFile[][] = [];
            data.retryRequests$.subscribe(files => retried.push(files));
            data.processProgressEvent({ status: 'error', uploadingFile: file, uploadError: buildUploadError('NAME_TAKEN') });

            const row = data.filesProgress[0];
            expect([row.failed, row.retryable, row.renameTo]).toEqual([true, false, 'report (1).pdf']);
            expect(data.retryableCount()).toBe(0);

            data.uploadAs(row);

            expect(file.key).toBe('drop/report (1).pdf');
            expect([row.name, row.failed, row.retrying, row.renameTo]).toEqual(['report (1).pdf', false, true, null]);
            expect(retried).toEqual([[file]]);
        });

        it('offers nothing for any other failure', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);
            data.processProgressEvent({ status: 'error', uploadingFile: file, uploadError: buildUploadError('ACCESS_DENIED') });

            expect(data.filesProgress[0].renameTo).toBeNull();
        });
    });

    describe('a failed loose file', () => {
        it('marks the row failed with the mapped message and retryability', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);

            data.processProgressEvent({
                status: 'error', uploadingFile: file, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            const row = data.filesProgress[0];
            expect(row.failed).toBe(true);
            expect(row.errorMessage).toContain('Server error');
            expect(row.complete).toBe(false);
        });

        it('maps a raw error when the event carries no uploadError', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);

            data.processProgressEvent({
                status: 'error', uploadingFile: file, error: new TypeError('Failed to fetch'),
            });

            expect(data.filesProgress[0].errorMessage).toContain('Network error');
        });
    });

    describe('two loose files that share a basename in one batch', () => {
        it('settles each row by file identity instead of colliding on the first match', () => {
            // Same basename, distinct keys - e.g. two identically-named files dragged in
            // from different source folders in a single gesture.
            const first = uploadingFile('dup.txt', '', BATCH, 'folder-a/dup.txt');
            const second = uploadingFile('dup.txt', '', BATCH, 'folder-b/dup.txt');
            data.add([first, second]);

            const summaries: BatchSummary[] = [];
            data.batchSettled$.subscribe(summary => summaries.push(summary));

            data.processProgressEvent({ status: 'completed', uploadingFile: first });
            data.processProgressEvent({
                status: 'error', uploadingFile: second, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            const rowForFirst = data.filesProgress.find(f => f.uploadingFile === first);
            const rowForSecond = data.filesProgress.find(f => f.uploadingFile === second);

            expect(rowForFirst.complete, 'the completed file must not also be marked failed').toBe(true);
            expect(rowForFirst.failed).toBe(false);
            expect(rowForSecond.failed, 'the failed file must be reflected on its own row').toBe(true);
            expect(rowForSecond.complete).toBe(false);

            expect(summaries).toEqual([
                { batchId: BATCH, total: 2, uploaded: 1, failed: 1, retried: false, newlyUploaded: 1, newlyUploadedBytes: 1, newlyFailed: 1 },
            ]);
        });
    });

    describe('a failed file inside a folder', () => {
        it('counts the failure and completes the folder so the row stops spinning', () => {
            const ok = uploadingFile('one.txt', 'docs/one.txt');
            const bad = uploadingFile('two.txt', 'docs/two.txt');
            data.add([ok, bad]);

            data.processProgressEvent({ status: 'completed', uploadingFile: ok });
            data.processProgressEvent({
                status: 'error', uploadingFile: bad, uploadError: buildUploadError('ACCESS_DENIED'),
            });

            const folder = data.directoriesProgress[0];
            expect(folder.completedChildren).toBe(1);
            expect(folder.failedFiles).toBe(1);
            const failedChild = folder.children.find(child => child.failed);
            expect(failedChild.name).toBe('two.txt');
            expect(failedChild.errorMessage).toBe('Access denied — check bucket permissions');
            expect(folder.complete, 'folder must settle once every file has completed or failed').toBe(true);
        });
    });

    describe('batchSettled$', () => {
        it('emits once with the batch tally when every file has settled', () => {
            const summaries: BatchSummary[] = [];
            data.batchSettled$.subscribe(summary => summaries.push(summary));

            const ok = uploadingFile('ok.txt');
            const bad = uploadingFile('bad.txt');
            data.add([ok, bad]);

            data.processProgressEvent({ status: 'completed', uploadingFile: ok });
            expect(summaries.length, 'must not settle mid-batch').toBe(0);

            data.processProgressEvent({
                status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            expect(summaries).toEqual([
                { batchId: BATCH, total: 2, uploaded: 1, failed: 1, retried: false, newlyUploaded: 1, newlyUploadedBytes: 1, newlyFailed: 1 },
            ]);
        });
    });

    describe('batchSettled$ reporting', () => {
        let summaries: BatchSummary[];
        beforeEach(() => {
            summaries = [];
            data.batchSettled$.subscribe(summary => summaries.push(summary));
        });

        it('reports the bytes of the files that completed, not of the ones that failed', () => {
            const ok = sizedUploadingFile('ok.txt', 10);
            const bad = sizedUploadingFile('bad.txt', 20);
            data.add([ok, bad]);

            data.processProgressEvent({ status: 'completed', uploadingFile: ok });
            data.processProgressEvent({
                status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            expect(summaries[0]).toEqual(expect.objectContaining({ newlyUploaded: 1, newlyUploadedBytes: 10 }));
        });

        it('reports only what a retry completed', () => {
            const ok = sizedUploadingFile('ok.txt', 10);
            const bad = sizedUploadingFile('bad.txt', 20);
            data.add([ok, bad]);
            data.processProgressEvent({ status: 'completed', uploadingFile: ok });
            data.processProgressEvent({
                status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            data.retryAllFailed();
            data.processProgressEvent({ status: 'completed', uploadingFile: bad });

            expect(summaries.map(x => [x.uploaded, x.newlyUploaded, x.newlyUploadedBytes, x.retried])).toEqual([
                [1, 1, 10, false],
                [2, 1, 20, true],
            ]);
        });

        // A non-retryable failure stays failed across a retry of the others; it must count once.
        it('counts a failure in the settle it happened in, not on every later settle', () => {
            const ok = sizedUploadingFile('ok.txt', 10);
            const big = sizedUploadingFile('big.bin', 20);
            const flaky = sizedUploadingFile('flaky.txt', 30);
            data.add([ok, big, flaky]);
            data.processProgressEvent({ status: 'completed', uploadingFile: ok });
            data.processProgressEvent({
                status: 'error', uploadingFile: big, uploadError: buildUploadError('TOO_LARGE', 'too large'),
            });
            data.processProgressEvent({
                status: 'error', uploadingFile: flaky, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            data.retryAllFailed();
            data.processProgressEvent({ status: 'completed', uploadingFile: flaky });

            expect(summaries.map(x => [x.failed, x.newlyFailed, x.newlyUploaded])).toEqual([
                [2, 2, 1],
                [1, 0, 1],
            ]);
        });

        it('sums bytes of completed folder children as well as loose files', () => {
            const loose = sizedUploadingFile('loose.txt', 10);
            const child = sizedUploadingFile('one.txt', 40, 'docs/one.txt');
            data.add([loose, child]);

            data.processProgressEvent({ status: 'completed', uploadingFile: loose });
            data.processProgressEvent({ status: 'completed', uploadingFile: child });

            expect(summaries[0]).toEqual(expect.objectContaining({ newlyUploaded: 2, newlyUploadedBytes: 50 }));
        });
    });

    describe('a duplicate terminal event', () => {
        it('does not settle the batch a second time', () => {
            const summaries: BatchSummary[] = [];
            data.batchSettled$.subscribe(summary => summaries.push(summary));
            const only = sizedUploadingFile('only.txt', 10);
            data.add([only]);
            data.processProgressEvent({ status: 'completed', uploadingFile: only });

            data.processProgressEvent({ status: 'completed', uploadingFile: only });

            expect(summaries.length).toBe(1);
        });
    });

    describe('drainUnsettled', () => {
        it('hands over what an unsettled batch has completed, once', () => {
            const done = sizedUploadingFile('done.txt', 10);
            const pending = sizedUploadingFile('pending.txt', 20);
            data.add([done, pending]);
            data.processProgressEvent({ status: 'completed', uploadingFile: done });

            expect(data.drainUnsettled()).toEqual([
                { batchId: BATCH, newlyUploaded: 1, newlyUploadedBytes: 10, newlyFailed: 0, retried: false },
            ]);
            expect(data.drainUnsettled()).toEqual([]);
        });

        // A drop stopped before anything landed is still a drop that was stopped.
        it('hands over a zero entry for a batch stopped before any file settled', () => {
            data.add([sizedUploadingFile('a.txt', 10), sizedUploadingFile('b.txt', 20)]);

            expect(data.drainUnsettled()).toEqual([
                { batchId: BATCH, newlyUploaded: 0, newlyUploadedBytes: 0, newlyFailed: 0, retried: false },
            ]);
        });

        it('has nothing to hand over for a batch that settled', () => {
            const done = sizedUploadingFile('done.txt', 10);
            data.add([done]);
            data.processProgressEvent({ status: 'completed', uploadingFile: done });

            expect(data.drainUnsettled()).toEqual([]);
        });

        it('has nothing to hand over after reset', () => {
            const done = sizedUploadingFile('done.txt', 10);
            data.add([done, sizedUploadingFile('pending.txt', 20)]);
            data.processProgressEvent({ status: 'completed', uploadingFile: done });

            data.reset();

            expect(data.drainUnsettled()).toEqual([]);
        });
    });

    describe('settling a batch by its pending count', () => {
        const fail = (file: UploadingFile) => data.processProgressEvent({
            status: 'error', uploadingFile: file, uploadError: buildUploadError('SERVER', 'HTTP 500'),
        });

        it('settles once a replaced, a failed and an uploaded file are all done, then again after a retry', () => {
            const summaries: BatchSummary[] = [];
            data.batchSettled$.subscribe(summary => summaries.push(summary));
            const replaced = uploadingFile('old.txt');
            const flaky = uploadingFile('flaky.txt', 'docs/flaky.txt');
            const ok = uploadingFile('ok.txt');
            data.add([replaced, flaky, ok]);

            data.processProgressEvent({ status: 'replaced', uploadingFile: replaced });
            fail(flaky);
            expect(summaries.length, 'one file still pending').toBe(0);
            data.processProgressEvent({ status: 'completed', uploadingFile: ok });
            expect(summaries.map(summary => [summary.uploaded, summary.failed, summary.total])).toEqual([[1, 1, 2]]);

            data.retryAllFailed();
            expect(data.hasPendingUploads()).toBe(true);
            data.processProgressEvent({ status: 'completed', uploadingFile: flaky });

            expect(summaries.map(summary => [summary.uploaded, summary.failed, summary.total])).toEqual([[1, 1, 2], [2, 0, 2]]);
            const overall = data.overallProgress();
            expect(overall.skipped).toBe(1);
            expect(overall.writeBytes, 'a replaced file is not written').toBe(2);
            expect(data.title()).toMatch(/^Uploaded 2 items/);
        });

        it('finds a row the panel kept after dropping the settled rows of an earlier batch', () => {
            const summaries: BatchSummary[] = [];
            data.batchSettled$.subscribe(summary => summaries.push(summary));
            const earlier = uploadingFile('earlier.txt', '', 'batch-0');
            data.add([earlier]);
            data.processProgressEvent({ status: 'completed', uploadingFile: earlier });
            data.now = () => Date.now() + 60 * 60 * 1000;

            const later = uploadingFile('later.txt', '', 'batch-2');
            data.add([later]);
            data.processProgressEvent({ status: 'completed', uploadingFile: later });

            expect(data.filesProgress.map(row => row.name)).toEqual(['later.txt']);
            expect(summaries.map(summary => summary.batchId)).toEqual(['batch-0', 'batch-2']);
        });

        it('ignores an event for a row the panel dropped', () => {
            const earlier = uploadingFile('earlier.txt', '', 'batch-0');
            data.add([earlier]);
            data.processProgressEvent({ status: 'completed', uploadingFile: earlier });
            data.now = () => Date.now() + 60 * 60 * 1000;
            data.add([uploadingFile('later.txt', '', 'batch-2')]);

            data.processProgressEvent({ status: 'completed', uploadingFile: earlier });

            expect(data.filesProgress.map(row => row.name)).toEqual(['later.txt']);
            expect(data.hasPendingUploads()).toBe(true);
        });
    });

    describe('retryAllFailed', () => {
        it('re-emits only the retryable failures and resets their rows', () => {
            const retryable = uploadingFile('flaky.txt');
            const permanent = uploadingFile('huge.bin');
            data.add([retryable, permanent]);
            data.processProgressEvent({
                status: 'error', uploadingFile: retryable, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });
            data.processProgressEvent({
                status: 'error', uploadingFile: permanent, uploadError: buildUploadError('TOO_LARGE'),
            });

            const requeued: UploadingFile[][] = [];
            data.retryRequests$.subscribe(files => requeued.push(files));

            expect(data.retryableCount()).toBe(1);
            data.retryAllFailed();

            expect(requeued).toEqual([[retryable]]);
            expect(data.filesProgress.find(f => f.name === 'flaky.txt').failed).toBe(false);
            expect(data.filesProgress.find(f => f.name === 'huge.bin').failed, 'a non-retryable failure stays failed').toBe(true);
            expect(data.retryableCount()).toBe(0);
        });

        // The folder branch resets started/loaded; the loose branch used to not,
        // so a retried loose file jumped straight to In progress and its stale bytes made
        // the overall byte bar run backwards until the next progress event landed.
        it('clears started and loaded on a retried loose file', () => {
            const flaky = uploadingFile('flaky.txt');
            data.add([flaky]);
            data.processProgressEvent({ status: 'uploading', uploadingFile: flaky, loaded: 1, total: 2 });
            data.processProgressEvent({
                status: 'error', uploadingFile: flaky, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });
            expect(data.filesProgress[0].started).toBe(true);
            expect(data.filesProgress[0].loaded).toBe(1);

            data.retryAllFailed();

            const row = data.filesProgress[0];
            expect(row.started, 'a requeued file is queued, not in progress').toBe(false);
            expect(row.loaded, 'stale bytes inflate the overall bar').toBe(0);
            expect(data.overallProgress().movedBytes).toBe(0);
        });

        it('marks the batch retried so a later clean settle can be announced', () => {
            const summaries: BatchSummary[] = [];
            const file = uploadingFile('flaky.txt');
            data.add([file]);
            data.processProgressEvent({
                status: 'error', uploadingFile: file, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });
            data.batchSettled$.subscribe(summary => summaries.push(summary));

            data.retryAllFailed();
            data.processProgressEvent({ status: 'completed', uploadingFile: file });

            expect(summaries).toEqual([
                { batchId: BATCH, total: 1, uploaded: 1, failed: 0, retried: true, newlyUploaded: 1, newlyUploadedBytes: 1, newlyFailed: 0 },
            ]);
        });

        // Every existing retry test above uses a loose file. The directory branch of
        // resetForRetry had no coverage at all before this.
        describe('a retryable failure on a file inside a folder', () => {
            it('rolls back the folder failed count, un-settles the folder, and re-emits the file', () => {
                const ok = uploadingFile('one.txt', 'docs/one.txt');
                const bad = uploadingFile('two.txt', 'docs/two.txt');
                data.add([ok, bad]);
                data.processProgressEvent({ status: 'completed', uploadingFile: ok });
                data.processProgressEvent({
                    status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
                });

                const settledFolder = data.directoriesProgress[0];
                expect(settledFolder.failedFiles).toBe(1);
                expect(settledFolder.children.filter(child => child.failed).length).toBe(1);
                expect(settledFolder.complete, 'folder settles once every file has completed or failed').toBe(true);

                const requeued: UploadingFile[][] = [];
                data.retryRequests$.subscribe(files => requeued.push(files));

                data.retryAllFailed();

                const folder = data.directoriesProgress[0];
                expect(folder.failedFiles).toBe(0);
                expect(folder.children.some(child => child.failed)).toBe(false);
                expect(folder.complete, 'the folder is back in flight, not settled').toBe(false);
                expect(requeued).toEqual([[bad]]);
            });

            it('settles the batch once the retried folder file completes', () => {
                const ok = uploadingFile('one.txt', 'docs/one.txt');
                const bad = uploadingFile('two.txt', 'docs/two.txt');
                data.add([ok, bad]);
                data.processProgressEvent({ status: 'completed', uploadingFile: ok });
                data.processProgressEvent({
                    status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
                });

                const summaries: BatchSummary[] = [];
                data.batchSettled$.subscribe(summary => summaries.push(summary));

                data.retryAllFailed();
                data.processProgressEvent({ status: 'completed', uploadingFile: bad });

                const folder = data.directoriesProgress[0];
                expect(folder.complete).toBe(true);
                expect(summaries).toEqual([
                    { batchId: BATCH, total: 2, uploaded: 2, failed: 0, retried: true, newlyUploaded: 1, newlyUploadedBytes: 1, newlyFailed: 0 },
                ]);
            });
        });
    });

    // The subjects are ReplaySubject(1) on an app-lifetime instance, so a reset that
    // only reassigns the arrays leaves the previous batch's rows -- and through them
    // every UploadingFile and File handle -- pinned in the replay buffer until the
    // next upload emits. Closing the dialog must actually release them.
    it('reset emits the cleared rows so nothing stays pinned in the replay buffer', () => {
        data.add([uploadingFile('a.txt'), uploadingFile('b.txt', 'docs/b.txt')]);

        data.reset();

        let replayedFiles: unknown[];
        let replayedDirectories: unknown[];
        data.fileProgressChange.subscribe(files => replayedFiles = files);
        data.directoryProgressChange.subscribe(dirs => replayedDirectories = dirs);

        expect(replayedFiles, 'a late subscriber must not see the old batch').toEqual([]);
        expect(replayedDirectories).toEqual([]);
    });

    it('reset clears batch bookkeeping as well as the rows', () => {
        const file = uploadingFile('a.txt');
        data.add([file]);
        data.processProgressEvent({
            status: 'error', uploadingFile: file, uploadError: buildUploadError('SERVER', 'HTTP 500'),
        });

        data.reset();

        expect(data.filesProgress).toEqual([]);
        expect(data.retryableCount()).toBe(0);
    });

    describe('hasPendingUploads', () => {
        it('is true for a freshly added file and false once it completes', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);
            expect(data.hasPendingUploads()).toBe(true);

            data.processProgressEvent({ uploadingFile: file, status: 'completed' });
            expect(data.hasPendingUploads()).toBe(false);
        });

        it('is false once a file has failed -- a failure is settled, not pending', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);
            data.processProgressEvent({
                uploadingFile: file, status: 'error', uploadError: buildUploadError('NETWORK'),
            });
            expect(data.hasPendingUploads()).toBe(false);
        });

        it('keeps a folder pending until every file in it has settled', () => {
            const one = uploadingFile('one.txt', 'dir/one.txt');
            const two = uploadingFile('two.txt', 'dir/two.txt');
            data.add([one, two]);
            expect(data.hasPendingUploads()).toBe(true);

            data.processProgressEvent({ uploadingFile: one, status: 'completed' });
            expect(data.hasPendingUploads()).toBe(true);

            data.processProgressEvent({
                uploadingFile: two, status: 'error', uploadError: buildUploadError('NETWORK'),
            });
            expect(data.hasPendingUploads()).toBe(false);
        });
    });

    describe('summary', () => {
        it('counts completed and total across loose files and folders', () => {
            const loose = uploadingFile('a.txt');
            const inDir = uploadingFile('one.txt', 'dir/one.txt');
            const alsoInDir = uploadingFile('two.txt', 'dir/two.txt');
            data.add([loose, inDir, alsoInDir]);

            data.processProgressEvent({ uploadingFile: loose, status: 'completed' });
            data.processProgressEvent({ uploadingFile: inDir, status: 'completed' });

            expect(data.overallProgress()).toEqual(expect.objectContaining({ completed: 2, total: 3 }));
        });

        it('keeps a failed file in the total but out of completed', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);
            data.processProgressEvent({
                uploadingFile: file, status: 'error', uploadError: buildUploadError('NETWORK'),
            });
            expect(data.overallProgress()).toEqual(expect.objectContaining({ completed: 0, total: 1 }));
        });
    });

    describe('events arriving after reset', () => {
        it('ignores a progress event for a row that no longer exists', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);
            data.reset();
            expect(() => data.processProgressEvent({
                uploadingFile: file, status: 'uploading', loaded: 1, total: 2,
            })).not.toThrow();
        });

        it('ignores a completed event for a row that no longer exists', () => {
            const file = uploadingFile('a.txt');
            data.add([file]);
            data.reset();
            expect(() => data.processProgressEvent({
                uploadingFile: file, status: 'completed',
            })).not.toThrow();
        });

        it('ignores a directory progress event for a row that no longer exists', () => {
            const file = uploadingFile('one.txt', 'dir/one.txt');
            data.add([file]);
            data.reset();
            expect(() => data.processProgressEvent({
                uploadingFile: file, status: 'uploading', loaded: 1, total: 2,
            })).not.toThrow();
        });
    });

    // Characterisation tests for the children/derived-counter refactor. They assert
    // today's behaviour so the refactor cannot change it silently. checkBatchSettled
    // drives the executor's one-per-batch toast: a derived count that disagrees by one
    // file either stops the batch settling or settles it early, with no visible error.
    describe('batch settling across mixed loose files and folders', () => {
        it('settles once, with counts spanning both loose files and folder members', () => {
            const summaries: BatchSummary[] = [];
            const loose = uploadingFile('loose.txt');
            const inDirOk = uploadingFile('one.txt', 'docs/one.txt');
            const inDirBad = uploadingFile('two.txt', 'docs/two.txt');
            data.add([loose, inDirOk, inDirBad]);
            data.batchSettled$.subscribe(summary => summaries.push(summary));

            data.processProgressEvent({ status: 'completed', uploadingFile: loose });
            expect(summaries.length, 'not settled yet').toBe(0);
            data.processProgressEvent({ status: 'completed', uploadingFile: inDirOk });
            expect(summaries.length, 'not settled yet').toBe(0);
            data.processProgressEvent({
                status: 'error', uploadingFile: inDirBad, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            expect(summaries).toEqual([
                { batchId: BATCH, total: 3, uploaded: 2, failed: 1, retried: false, newlyUploaded: 2, newlyUploadedBytes: 2, newlyFailed: 1 },
            ]);
        });

        it('reports a folder total of every file in it, not one per folder', () => {
            const a = uploadingFile('a.txt', 'docs/a.txt');
            const b = uploadingFile('b.txt', 'docs/b.txt');
            const c = uploadingFile('c.txt', 'docs/nested/c.txt');
            data.add([a, b, c]);

            expect(data.directoriesProgress.length, 'one folder row').toBe(1);
            expect(data.directoriesProgress[0].filesToUpload).toBe(3);
            expect(data.overallProgress()).toEqual(expect.objectContaining({ completed: 0, total: 3 }));
        });

        it('credits the whole file on completion, not the last loaded value', () => {
            const a = sizedUploadingFile('a.bin', 10, 'docs/a.bin');
            data.add([a, uploadingFile('b.txt', 'docs/b.txt')]);
            data.processProgressEvent({ status: 'uploading', uploadingFile: a, loaded: 4, total: 10 });

            data.processProgressEvent({ status: 'completed', uploadingFile: a });

            expect(data.directoriesProgress[0].children[0].loaded).toBe(10);
        });

        it('does not double-count folder members in filesProgress', () => {
            data.add([uploadingFile('a.txt', 'docs/a.txt'), uploadingFile('loose.txt')]);

            expect(data.filesProgress.length, 'loose files only').toBe(1);
            expect(data.overallProgress().total).toBe(2);
        });
    });

    describe('directory children', () => {
        it('keeps a child row per file, named by its path relative to the folder root', () => {
            data.add([
                uploadingFile('a.txt', 'docs/a.txt'),
                uploadingFile('c.txt', 'docs/nested/c.txt'),
            ]);

            expect(data.directoriesProgress[0].children.map(child => child.name))
                .toEqual(['a.txt', 'nested/c.txt']);
        });

        it('derives every counter from its children', () => {
            const a = uploadingFile('a.txt', 'docs/a.txt');
            const b = uploadingFile('b.txt', 'docs/b.txt');
            data.add([a, b]);
            data.processProgressEvent({ status: 'completed', uploadingFile: a });
            data.processProgressEvent({
                status: 'error', uploadingFile: b, uploadError: buildUploadError('SERVER', 'HTTP 500'),
            });

            const folder = data.directoriesProgress[0];
            expect(folder.filesToUpload).toBe(2);
            expect(folder.completedChildren).toBe(1);
            expect(folder.failedFiles).toBe(1);
            expect(folder.complete).toBe(true);
            expect(folder.pending).toBe(false);
        });

        it('marks a child failed with its own message rather than a joined string', () => {
            const bad = uploadingFile('two.txt', 'docs/two.txt');
            data.add([bad]);
            data.processProgressEvent({
                status: 'error', uploadingFile: bad, uploadError: buildUploadError('ACCESS_DENIED'),
            });

            const child = data.directoriesProgress[0].children[0];
            expect(child.failed).toBe(true);
            expect(child.errorMessage).toBe('Access denied — check bucket permissions');
        });

        it('floors the overall percentage so the bar label stays readable', () => {
            const a = uploadingFile('a.txt', 'docs/a.txt');
            data.add([a, uploadingFile('b.txt', 'docs/b.txt'), uploadingFile('c.txt', 'docs/c.txt')]);

            data.processProgressEvent({ status: 'completed', uploadingFile: a });

            expect(data.overallProgress().percentage, '1 of 3 bytes = 33.333…, floored').toBe(33);
        });

        it('totals files and bytes across loose files and folders', () => {
            const loose = uploadingFile('loose.txt');
            const inDir = uploadingFile('a.txt', 'docs/a.txt');
            const queued = uploadingFile('b.txt', 'docs/b.txt');
            data.add([loose, inDir, queued]);
            data.processProgressEvent({ status: 'completed', uploadingFile: loose });
            data.processProgressEvent({
                status: 'error', uploadingFile: inDir, uploadError: buildUploadError('TOO_LARGE'),
            });

            // The bar fills by what settled, either way, with the failed third inside it; the
            // bytes count only what landed.
            expect(data.overallProgress()).toEqual(expect.objectContaining({
                completed: 1, total: 3, failed: 1, skipped: 0,
                movedBytes: 1, writeBytes: 3, percentage: 66, failedPercentage: 33,
                listing: false,
            }));
        });

        it('reports 0% rather than NaN before anything has been added', () => {
            expect(data.overallProgress().percentage).toBe(0);
        });

        it('marks a row started only once a progress event has arrived for it', () => {
            const loose = uploadingFile('loose.txt');
            const child = uploadingFile('a.txt', 'docs/a.txt');
            data.add([loose, child]);

            expect(data.filesProgress[0].started).toBe(false);
            expect(data.directoriesProgress[0].children[0].started).toBe(false);

            data.processProgressEvent({ status: 'uploading', uploadingFile: loose, loaded: 1, total: 2 });
            data.processProgressEvent({ status: 'uploading', uploadingFile: child, loaded: 1, total: 2 });

            expect(data.filesProgress[0].started).toBe(true);
            expect(data.directoriesProgress[0].children[0].started).toBe(true);
        });
    });
    describe('readings', () => {
        // A single device PUT reports nothing before it lands: the row starts when it is sent,
        // and spins until a reading counts bytes.
        it('starts a row on a zero reading, measured only once bytes are counted', () => {
            const file = sizedUploadingFile('a.bin', 100);
            data.add([file]);

            data.reading(file, 0);
            expect(data.filesProgress[0].started).toBe(true);
            expect(data.filesProgress[0].measured).toBe(false);

            data.reading(file, 10);
            expect(data.filesProgress[0].measured).toBe(true);
        });

        it('re-emits a row only on its first reading, and says the rest on bytes$', () => {
            const file = sizedUploadingFile('a.bin', 100);
            data.add([file]);
            let rows = 0;
            let bytes = 0;
            data.fileProgressChange.subscribe(() => rows++);
            data.bytes$.subscribe(() => bytes++);
            rows = 0;

            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 10, total: 100 });
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 20, total: 100 });
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 30, total: 100 });

            expect(rows, 'the first reading moves the row to In progress').toBe(1);
            expect(bytes).toBe(2);
            expect(data.filesProgress[0].loaded).toBe(30);
        });

        // A multipart upload that falls back to one PUT sends its bytes again from the start.
        it('follows a restart down, and counts no bytes backwards in the pace', () => {
            let at = 0;
            data.now = () => at;
            const file = sizedUploadingFile('a.bin', 10_000);
            data.add([file]);
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 6_000, total: 10_000 });
            at = 1000;
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 0, total: 10_000 });

            expect(data.filesProgress[0].loaded).toBe(0);
            expect(data.overallProgress().movedBytes).toBe(0);
            expect(data.overallProgress().bytesPerSecond, '6 kB moved in the first second').toBe(6_000);
        });

        it('ignores a reading for a row that already settled', () => {
            const file = sizedUploadingFile('a.bin', 100);
            data.add([file]);
            data.processProgressEvent({ status: 'completed', uploadingFile: file });
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 10, total: 100 });

            expect(data.filesProgress[0].loaded).toBe(100);
        });

        it("measures a row's pace and the panel's", () => {
            let at = 0;
            data.now = () => at;
            const file = sizedUploadingFile('a.bin', 10_000);
            const other = sizedUploadingFile('b.bin', 10_000);
            data.add([file, other]);
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 0, total: 10_000 });
            at = 1000;
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 1000, total: 10_000 });

            expect(data.filesProgress.find(row => row.name === 'a.bin')!.bytesPerSecond).toBe(1000);
            const overall = data.overallProgress();
            expect(overall.bytesPerSecond).toBe(1000);
            expect(overall.secondsLeft, '9 kB of one file and 10 kB of the other, at 1 kB/s').toBe(19);
        });
    });

    describe('places', () => {
        it('counts the same folder in two buckets as two places', () => {
            const first = uploadingFile('a.txt');
            const second = { ...uploadingFile('b.txt', '', 'batch-2'), storageDescriptor: { connectionId: 'c1', rootId: 'b2' } } as UploadingFile;
            data.add([first]);
            data.add([second]);

            expect(data.placeCount()).toBe(2);
        });
    });

    describe('a new batch on an idle panel', () => {
        let at: number;

        beforeEach(() => {
            at = 0;
            data.now = () => at;
        });

        it('drops what finished earlier and keeps what failed', () => {
            const done = uploadingFile('done.txt');
            const bad = uploadingFile('bad.txt', '', 'batch-bad');
            const doneDir = uploadingFile('a.txt', 'docs/a.txt');
            data.add([done, doneDir]);
            data.add([bad]);
            data.processProgressEvent({ status: 'completed', uploadingFile: done });
            data.processProgressEvent({ status: 'completed', uploadingFile: doneDir });
            data.processProgressEvent({ status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500') });
            at = 10_000;

            data.add([uploadingFile('next.txt', '', 'batch-2')]);

            expect(data.filesProgress.map(row => row.name)).toEqual(['next.txt', 'bad.txt']);
            expect(data.directoriesProgress).toEqual([]);
            expect(data.retryableCount(), 'the kept failure can still be retried').toBe(1);
        });

        // A retry settles the batch again over its rows, so its summary must still count them all.
        it('keeps a batch whole while any of it failed', () => {
            const done = uploadingFile('done.txt');
            const bad = uploadingFile('bad.txt');
            data.add([done, bad]);
            data.processProgressEvent({ status: 'completed', uploadingFile: done });
            data.processProgressEvent({ status: 'error', uploadingFile: bad, uploadError: buildUploadError('SERVER', 'HTTP 500') });
            at = 10_000;
            const summaries: BatchSummary[] = [];
            data.batchSettled$.subscribe(summary => summaries.push(summary));

            data.add([uploadingFile('next.txt', '', 'batch-2')]);
            data.retryAllFailed();
            data.processProgressEvent({ status: 'completed', uploadingFile: bad });

            expect(data.filesProgress.map(row => row.name)).toEqual(['next.txt', 'done.txt', 'bad.txt']);
            expect(summaries[0]).toEqual(expect.objectContaining({ batchId: BATCH, total: 2, uploaded: 2 }));
        });

        it("keeps what settled a moment ago, as the same gesture's", () => {
            const done = uploadingFile('done.txt');
            data.add([done]);
            data.processProgressEvent({ status: 'completed', uploadingFile: done });
            at = 500;

            data.add([uploadingFile('next.txt', '', 'batch-2')]);

            expect(data.filesProgress.length).toBe(2);
        });

        it('keeps everything while the panel is still busy', () => {
            const done = uploadingFile('done.txt');
            data.add([done, uploadingFile('slow.txt')]);
            data.processProgressEvent({ status: 'completed', uploadingFile: done });
            at = 10_000;

            data.add([uploadingFile('next.txt', '', 'batch-2')]);

            expect(data.filesProgress.length).toBe(3);
        });
    });

    describe('failures', () => {
        it('marks a row retrying until it settles again', () => {
            const flaky = uploadingFile('flaky.txt');
            data.add([flaky]);
            data.processProgressEvent({ status: 'error', uploadingFile: flaky, uploadError: buildUploadError('SERVER', 'HTTP 500') });

            data.retryAllFailed();
            expect(data.filesProgress[0].retrying).toBe(true);

            data.processProgressEvent({ status: 'completed', uploadingFile: flaky });
            expect(data.filesProgress[0].retrying).toBe(false);
        });

        it('counts no bytes for a failed file, however far it got', () => {
            const file = sizedUploadingFile('a.bin', 100);
            data.add([file]);
            data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded: 60, total: 100 });
            data.processProgressEvent({ status: 'error', uploadingFile: file, uploadError: buildUploadError('SERVER', 'HTTP 500') });

            expect(data.overallProgress().movedBytes).toBe(0);
            expect(data.overallProgress().failedPercentage).toBe(100);
        });
    });
});
