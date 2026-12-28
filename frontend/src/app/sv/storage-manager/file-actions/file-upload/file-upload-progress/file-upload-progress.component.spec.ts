import type { Mock } from 'vitest';
import { NgZone } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { ZIndexUtils } from 'primeng/utils';

import { UploadProgressData } from '../file-upload-processor/UploadProgressData';
import { buildUploadError } from '../upload-error';
import { FileUploadProgressComponent } from './file-upload-progress.component';
import { EntryIconComponent } from '../../../common/entry-icon/entry-icon.component';
import { ProgressPanelComponent } from '../../../common/progress-panel/progress-panel.component';
import { ManualClock } from '../../../common/progress-panel/testing/manual-clock';
import { UploadingFile } from '../../../service/dto/uploading-file';

const BATCH = 'batch-1';

function uploadingFile(name: string, size = 1, parentId = 'photos/', batchId = BATCH): UploadingFile {
    const file = new File(['x'], name);
    Object.defineProperty(file, 'size', { value: size });
    return {
        batchId,
        storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any,
        key: parentId + name,
        parentId,
        fileHandle: { relativePath: '', file },
    } as UploadingFile;
}

function inDirectory(name: string, dir = 'dir'): UploadingFile {
    return {
        batchId: BATCH,
        storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any,
        key: `photos/${dir}/${name}`,
        parentId: 'photos/',
        fileHandle: { relativePath: `${dir}/${name}`, file: new File(['x'], name) },
    } as UploadingFile;
}

const serverError = () => buildUploadError('SERVER', 'HTTP 500');

describe('FileUploadProgressComponent', () => {
    let fixture: ComponentFixture<FileUploadProgressComponent>;
    let data: UploadProgressData;
    let onCloseRequest: Mock;
    let clock: ManualClock;
    let config: {
        header: string;
        data: any;
    };
    let appended: HTMLElement | null = null;

    // The opener passes the dialog its first title; with none here, the panel writes it on the
    // frame after its first draw, which this flushes.
    const build = () => {
        fixture = TestBed.createComponent(FileUploadProgressComponent);
        fixture.detectChanges();
        clock.flush();
    };
    /** What the panel's own redraw does, without waiting for an animation frame. */
    const redraw = () => clock.flush();
    const el = (selector: string): HTMLElement | null => fixture.nativeElement.querySelector(selector);
    const all = (selector: string) => fixture.nativeElement.querySelectorAll(selector) as NodeListOf<HTMLElement>;
    const text = (selector: string) => (el(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const click = (selector: string) => {
        el(selector)!.click();
        fixture.detectChanges();
    };
    const closeLabel = () => text('[data-testid="upload-progress-close"]');
    const rowBar = () => el('.row .mini');
    const fail = (file: UploadingFile, error = serverError()) => data.processProgressEvent({ status: 'error', uploadingFile: file, uploadError: error });
    const complete = (file: UploadingFile) => data.processProgressEvent({ status: 'completed', uploadingFile: file });
    const read = (file: UploadingFile, loaded: number, total = file.fileHandle.file.size) => data.processProgressEvent({ status: 'uploading', uploadingFile: file, loaded, total });

    beforeEach(() => {
        data = new UploadProgressData();
        onCloseRequest = vi.fn();
        clock = new ManualClock();
        config = { header: '', data: { uploadProgressData: data, onCloseRequest, redrawClock: clock } };

        TestBed.configureTestingModule({
            declarations: [FileUploadProgressComponent, ProgressPanelComponent, EntryIconComponent],
            imports: [ButtonModule],
            providers: [{ provide: DynamicDialogConfig, useValue: config }],
        });
    });

    afterEach(() => {
        appended?.remove();
        appended = null;
    });

    describe('redraws', () => {
        // The point of the panel's own redraw: a reading must not make Angular check the page.
        it('draws a reading raised outside the Angular zone without entering the zone', () => {
            const a = uploadingFile('a.bin', 4_000_000);
            data.add([a, uploadingFile('b.bin', 4_000_000)]);
            read(a, 1_000_000);
            build();
            const zone = TestBed.inject(NgZone);
            let entered = 0;
            const watching = zone.onUnstable.subscribe(() => entered++);

            zone.runOutsideAngular(() => {
                read(a, 2_000_000);
                redraw();
            });
            watching.unsubscribe();

            expect(entered).toBe(0);
            expect(text('[data-testid="upload-overall-bytes"]')).toBe('2 of 8 MB');
        });

        it('makes one redraw of many readings', () => {
            const a = uploadingFile('a.bin', 1000);
            data.add([a, uploadingFile('b.bin', 1000)]);
            read(a, 1);
            build();
            const draw = vi.spyOn(fixture.componentInstance, 'draw');

            for (let loaded = 2; loaded < 52; loaded++) {
                read(a, loaded);
            }
            redraw();

            expect(draw).toHaveBeenCalledTimes(1);
        });

        it('stops redrawing once destroyed', () => {
            const a = uploadingFile('a.txt');
            data.add([a]);
            build();
            expect(config.header).toBe('Uploading a.txt to photos/');

            fixture.destroy();
            complete(a);
            redraw();

            expect(config.header, 'a destroyed panel must not keep writing to the dialog config').toBe('Uploading a.txt to photos/');
        });
    });

    describe('title', () => {
        // Written during the dialog's own first check, the title is one it has already drawn,
        // which dev builds report as ExpressionChangedAfterItHasBeenChecked.
        it('leaves the title alone on the first draw and writes it on the next frame', () => {
            data.add([uploadingFile('a.txt')]);
            fixture = TestBed.createComponent(FileUploadProgressComponent);
            fixture.detectChanges();

            expect(config.header).toBe('');

            redraw();

            expect(config.header).toBe('Uploading a.txt to photos/');
        });

        it('says what is uploading, and where to', () => {
            data.add([uploadingFile('a.txt'), uploadingFile('b.txt')]);
            build();

            expect(config.header).toBe('Uploading 2 files to photos/');
        });

        it('names a folder with its slash, and says items beside files', () => {
            data.add([inDirectory('one.txt')]);
            build();
            expect(config.header).toBe('Uploading dir/ to photos/');

            data.add([uploadingFile('a.txt')]);
            redraw();
            expect(config.header).toBe('Uploading 2 items to photos/');
        });

        it('says what landed when some files failed', () => {
            const ok = uploadingFile('ok.txt');
            const bad = uploadingFile('bad.txt');
            data.add([ok, bad]);
            complete(ok);
            fail(bad);
            build();

            expect(config.header).toBe('Uploaded 1 of 2 files to photos/');
        });

        it('counts a lone folder by its files when some failed', () => {
            const ok = inDirectory('ok.txt');
            const bad = inDirectory('bad.txt');
            data.add([ok, bad]);
            complete(ok);
            fail(bad);
            build();

            expect(config.header).toBe('Uploaded 1 of 2 files to photos/');
        });

        it('counts files, not items, when folders lost a file each', () => {
            const a = [inDirectory('1.txt', 'a'), inDirectory('2.txt', 'a')];
            const b = [inDirectory('1.txt', 'b'), inDirectory('2.txt', 'b')];
            data.add([...a, ...b]);
            complete(a[0]);
            fail(a[1]);
            complete(b[0]);
            fail(b[1]);
            build();

            expect(config.header).toBe('Uploaded 2 of 4 files to photos/');
        });

        it('says it could not upload when nothing landed', () => {
            const bad = uploadingFile('bad.txt');
            data.add([bad]);
            fail(bad);
            build();

            expect(config.header).toBe('Could not upload bad.txt to photos/');
        });

        it('counts the places when files go to several', () => {
            data.add([uploadingFile('a.txt', 1, 'photos/'), uploadingFile('b.txt', 1, 'docs/', 'batch-2')]);
            build();

            expect(config.header).toBe('Uploading 2 files to 2 places');
        });
    });

    describe('header', () => {
        it('counts files and bytes', () => {
            const a = uploadingFile('a.bin', 3_000_000);
            const b = uploadingFile('b.bin', 3_000_000);
            data.add([a, b]);
            complete(a);
            build();

            expect(text('[data-testid="upload-overall-counts"]')).toBe('1 of 2 files uploaded');
            expect(text('[data-testid="upload-overall-bytes"]')).toBe('3 of 6 MB');
        });

        it('counts a failure, and paints its share red', () => {
            const ok = uploadingFile('ok.bin', 1000);
            const bad = uploadingFile('bad.bin', 1000);
            data.add([ok, bad]);
            complete(ok);
            fail(bad);
            build();

            expect(text('[data-testid="upload-overall-counts"]')).toBe('1 of 2 files uploaded, 1 failed');
            expect(el('[data-testid="upload-overall-bar"] .fail-seg')!.style.width).toBe('50%');
        });

        it('shows a lone file by its bytes, with no list', () => {
            const a = uploadingFile('a.bin', 4_000_000);
            data.add([a]);
            read(a, 1_000_000);
            build();

            expect(text('[data-testid="upload-overall-counts"]')).toBe('1 of 4 MB uploaded');
            expect(el('.file-list .row')).toBeNull();
        });
    });

    // A full bar in the colour of a running upload read as one still going.
    describe('a finished upload', () => {
        const headline = () => text('[data-testid="upload-overall-complete"]');
        const bar = () => el('[data-testid="upload-overall-bar"]');

        it('swaps the bar for "Upload complete", and says the size once', () => {
            const a = uploadingFile('a.bin', 4_000_000);
            data.add([a]);
            read(a, 4_000_000);
            build();
            expect(headline(), 'every byte sent is not yet a finished upload').toBe('');
            expect(bar()).toBeTruthy();

            complete(a);
            redraw();

            expect(headline()).toBe('Upload complete');
            expect(bar()).toBeNull();
            expect(text('[data-testid="upload-overall-counts"]')).toBe('4 MB uploaded');
        });

        it('counts several files without "of"', () => {
            const files = [uploadingFile('a.bin', 1_000_000), uploadingFile('b.bin', 1_000_000)];
            data.add(files);
            files.forEach(complete);
            build();

            expect(text('[data-testid="upload-overall-counts"]')).toBe('2 files uploaded');
            expect(text('[data-testid="upload-overall-bytes"]')).toBe('2 MB');
        });

        it('keeps the bar when a file failed', () => {
            const ok = uploadingFile('ok.bin', 1000);
            const bad = uploadingFile('bad.bin', 1000);
            data.add([ok, bad]);
            complete(ok);
            fail(bad);
            build();

            expect(headline()).toBe('');
            expect(bar()).toBeTruthy();
        });

        it('shows the bar again when more files join', () => {
            const a = uploadingFile('a.bin', 1000);
            data.add([a]);
            complete(a);
            build();

            data.add([uploadingFile('b.bin', 1000)]);
            redraw();

            expect(headline()).toBe('');
            expect(bar()).toBeTruthy();
        });
    });

    describe('Retry', () => {
        const retryButton = () => el('[data-testid="upload-retry-failed"]');

        it('is not offered while a file is still in flight', () => {
            const flaky = uploadingFile('flaky.txt');
            data.add([flaky, uploadingFile('slow.txt')]);
            fail(flaky);
            build();

            expect(retryButton()).toBeNull();
        });

        it('is offered once every file has settled', () => {
            const flaky = uploadingFile('flaky.txt');
            const ok = uploadingFile('ok.txt');
            data.add([flaky, ok]);
            fail(flaky);
            complete(ok);
            build();

            expect(retryButton()!.textContent).toContain('Retry failed (1)');
        });

        // A file over 5 GB fails the same however often it is sent.
        it('is not offered when the only failure cannot be fixed by retrying', () => {
            const huge = uploadingFile('huge.bin');
            data.add([huge]);
            fail(huge, buildUploadError('TOO_LARGE'));
            build();

            expect(retryButton()).toBeNull();
        });

        // The real dialog opens before the upload starts, so its failure arrives live.
        it('appears when a single-file batch fails on an open panel', () => {
            const flaky = uploadingFile('flaky.txt');
            data.add([flaky]);
            build();

            fail(flaky);
            redraw();

            expect(retryButton()).toBeTruthy();
        });

        it('sends the failures again, which then read as retrying', () => {
            const flaky = uploadingFile('flaky.txt');
            const ok = uploadingFile('ok.txt');
            data.add([flaky, ok]);
            fail(flaky);
            complete(ok);
            build();
            const retried: UploadingFile[][] = [];
            data.retryRequests$.subscribe(files => retried.push(files));

            click('[data-testid="upload-retry-failed"]');
            redraw();

            expect(retried).toEqual([[flaky]]);
            expect(text('[data-testid="upload-group-queued"]')).toContain('Retrying');
        });
    });

    describe('rows', () => {
        it('spins on a file that has started but counted no bytes yet', () => {
            const a = uploadingFile('a.txt', 2);
            data.add([a, uploadingFile('b.txt')]);
            data.reading(a, 0);
            build();

            expect(el('[data-testid="upload-group-inProgress"] .pi-spinner')).toBeTruthy();
            expect(rowBar()).toBeNull();
        });

        it('draws a bar while a file uploads, and a check once it is done', () => {
            const a = uploadingFile('a.txt', 2);
            data.add([a, uploadingFile('b.txt')]);
            read(a, 1);
            build();
            expect(rowBar()).toBeTruthy();
            expect(closeLabel()).toBe('Stop uploading');

            complete(a);
            redraw();
            click('[data-testid="upload-group-toggle-uploaded"]');

            expect(el('[data-testid="upload-group-uploaded"] .mini')).toBeNull();
            expect(el('[data-testid="upload-row-done"]')).toBeTruthy();
        });

        it('offers to close rather than stop once nothing is pending', () => {
            const a = uploadingFile('a.txt');
            data.add([a]);
            complete(a);
            build();

            expect(closeLabel()).toBe('Close');
        });

        it('shows a failed file with its reason, and no check', () => {
            const a = uploadingFile('a.txt');
            data.add([a, uploadingFile('b.txt')]);
            fail(a);
            build();

            expect(el('[data-testid="upload-failed-a.txt"]')).toBeTruthy();
            expect(text('[data-testid="upload-error-a.txt"]')).toContain('Server error');
            expect(el('[data-testid="upload-group-failed"] [data-testid="upload-row-done"]')).toBeNull();
            expect(el('.pi-exclamation-triangle')).toBeNull();
        });

        it('opens a folder to show its files', () => {
            const file = inDirectory('one.txt');
            data.add([file]);
            fail(file);
            build();
            expect(el('[data-testid="upload-failed-one.txt"]'), 'children are hidden until the folder is opened').toBeNull();

            click('[data-testid="upload-folder-toggle-dir"]');

            expect(el('[data-testid="upload-failed-one.txt"]')).toBeTruthy();
            expect(el('[data-testid="upload-folder-toggle-dir"]')!.getAttribute('aria-expanded')).toBe('true');
            expect(el('[data-testid="upload-dir-failed"]')).toBeTruthy();
            expect(text('[data-testid="upload-folder-toggle-dir"]'), 'uploads count files').toContain('0 of 1 files');
        });

        // A folder spans states, so its successful files raise the Uploaded count
        // without an Uploaded row of their own; the count still shows, so the groups add up.
        it('shows a count-only tally for a group whose files all sit in a folder filed elsewhere', () => {
            const bad = inDirectory('bad.txt');
            const good = inDirectory('good.txt');
            data.add([bad, good]);
            complete(good);
            fail(bad);
            build();

            const header = el('[data-testid="upload-group-toggle-uploaded"]')!;
            expect(header.classList).toContain('tally');
            expect(header.textContent).toContain('1');
            expect(header.querySelector('.pi-chevron-right')).toBeNull();
        });

        it('checks a finished file inside a folder', () => {
            const file = inDirectory('one.txt');
            data.add([file]);
            complete(file);
            build();

            click('[data-testid="upload-group-toggle-uploaded"]');
            click('[data-testid="upload-folder-toggle-dir"]');

            expect(all('[data-testid="upload-row-done"]').length).toBe(1);
        });

        it('says where each file goes when they go to several places', () => {
            data.add([uploadingFile('a.txt', 1, 'photos/'), uploadingFile('b.txt', 1, 'docs/', 'batch-2')]);
            build();

            expect(Array.from(all('[data-testid="upload-group-queued"] .dest')).map(dest => dest.textContent!.trim()))
                .toEqual(['to photos/', 'to docs/']);
        });

        it('keeps quiet about where they go when they all go to one place', () => {
            data.add([uploadingFile('a.txt'), uploadingFile('b.txt')]);
            build();

            expect(el('.dest')).toBeNull();
        });
    });

    it('reads the outcome out once the upload settles', () => {
        const a = uploadingFile('a.txt');
        data.add([a, uploadingFile('b.txt')]);
        build();
        expect(text('[role="status"]')).toBe('');

        complete(a);
        fail(data.filesProgress.find(row => row.name === 'b.txt')!.uploadingFile);
        redraw();

        expect(text('[role="status"]')).toBe('Uploaded 1 of 2 files to photos/');
    });

    it('opens folded to its header on a phone', () => {
        config.data.collapsible = true;
        data.add([uploadingFile('a.txt'), uploadingFile('b.txt')]);
        build();

        expect(el('[data-testid="upload-group-toggle-queued"]')).toBeNull();

        click('[data-testid="upload-panel-fold"]');

        expect(el('[data-testid="upload-group-toggle-queued"]')).toBeTruthy();
    });

    // A control drawn from an out-of-zone redraw listens outside the zone: its click must still
    // run what it sets off inside the zone, and redraw what only the panel changed.
    describe('a click outside the Angular zone', () => {
        it('retries inside the zone', () => {
            const flaky = uploadingFile('flaky.txt');
            data.add([flaky, uploadingFile('ok.txt')]);
            fail(flaky);
            complete(data.filesProgress.find(row => row.name === 'ok.txt')!.uploadingFile);
            build();
            let inZone: boolean | null = null;
            vi.spyOn(data, 'retryAllFailed').mockImplementation(() => inZone = NgZone.isInAngularZone());

            // What the button's listener calls, from where such a listener runs.
            TestBed.inject(NgZone).runOutsideAngular(() => fixture.componentInstance.retry());

            expect(inZone).toBe(true);
        });

        it('opens a group without anything else running change detection', () => {
            const file = uploadingFile('a.txt');
            data.add([file, uploadingFile('b.txt')]);
            complete(file);
            build();

            TestBed.inject(NgZone).runOutsideAngular(() => el('[data-testid="upload-group-toggle-uploaded"]')!.click());

            expect(el('[data-testid="upload-group-uploaded"]')).toBeTruthy();
        });
    });

    describe('closing', () => {
        it('reports a close request when the button is clicked', () => {
            data.add([uploadingFile('a.txt')]);
            build();

            click('[data-testid="upload-progress-close"]');

            expect(onCloseRequest).toHaveBeenCalled();
        });

        it('reports a close request on Escape', () => {
            data.add([uploadingFile('a.txt')]);
            build();
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            expect(onCloseRequest).toHaveBeenCalled();
        });

        // Angular matches modifiers exactly, so plain keydown.escape never fires for Shift+Esc.
        it('reports a close request on Shift+Escape', () => {
            data.add([uploadingFile('a.txt')]);
            build();
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true }));
            expect(onCloseRequest).toHaveBeenCalled();
        });

        it('ignores Escape when this panel is not the topmost overlay', () => {
            data.add([uploadingFile('a.txt')]);
            build();

            const dialog = document.createElement('div');
            dialog.className = 'p-dialog';
            // Deliberately not the current top of PrimeNG's z-index stack.
            dialog.style.zIndex = String(ZIndexUtils.getCurrent() + 1);
            document.body.appendChild(dialog);
            dialog.appendChild(fixture.nativeElement);
            appended = dialog;

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

            expect(onCloseRequest).not.toHaveBeenCalled();
        });
    });
});
