import type { Mock } from 'vitest';
import { NgZone } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { ZIndexUtils } from 'primeng/utils';
import { DeletionRowsComponent } from './deletion-rows.component';
import { TransferProgressComponent } from './transfer-progress.component';
import { TransferProgressData } from './TransferProgressData';
import { EntryIconComponent } from '../../../common/entry-icon/entry-icon.component';
import { ProgressPanelComponent, PANEL_PAGE } from '../../../common/progress-panel/progress-panel.component';
import { ManualClock } from '../../../common/progress-panel/testing/manual-clock';
import { CopyMoveFileDescriptor } from '../../../../common/directives/file-drop-area/dropped-files';
import { S3Object } from '../../../service/dto/s3-object';

const BATCH = 'batch-1';

function object(key: string, size = 10): S3Object {
    return { key, bucket: 'src', size, lastModified: '' };
}

function fileDescriptor(id: string, isFolder = false, batchId = BATCH): CopyMoveFileDescriptor {
    // A folder's name is its last path segment, without the trailing slash, as an ExplorerItem has it.
    const name = isFolder ? id.replace(/\/$/, '').split('/').pop()! : id;
    return {
        batchId,
        destinationStorageDescriptor: { connectionId: 'c', rootId: 'bucket' },
        destinationPrefix: 'photos/',
        copyMoveItemsHandle: {
            action: 'copy',
            sourceItem: { id, name, isFolder, size: 1 },
        },
    } as any;
}

describe('TransferProgressComponent', () => {
    let fixture: ComponentFixture<TransferProgressComponent>;
    let progress: TransferProgressData;
    let closeRequestSpy: Mock;
    let clock: ManualClock;
    let config: {
        header: string;
        data: any;
    };

    // The opener passes the dialog its first title; with none here, the panel writes it on the
    // frame after its first draw, which this flushes.
    const build = () => {
        fixture = TestBed.createComponent(TransferProgressComponent);
        fixture.detectChanges();
        clock.flush();
    };
    /** What the panel's own redraw does, without waiting for an animation frame. */
    const redraw = () => clock.flush();
    const el = (selector: string): HTMLElement | null => fixture.nativeElement.querySelector(selector);
    const text = (selector: string) => (el(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const click = (selector: string) => {
        el(selector)!.click();
        fixture.detectChanges();
    };
    const panel = () => fixture.debugElement.query(By.directive(ProgressPanelComponent))
        .componentInstance as ProgressPanelComponent;

    beforeEach(() => {
        progress = new TransferProgressData();
        closeRequestSpy = vi.fn();
        clock = new ManualClock();
        config = { header: '', data: { transferProgressData: progress, onCloseRequest: closeRequestSpy, redrawClock: clock } };

        TestBed.configureTestingModule({
            declarations: [TransferProgressComponent, ProgressPanelComponent, EntryIconComponent, DeletionRowsComponent],
            imports: [ButtonModule],
            providers: [{ provide: DynamicDialogConfig, useValue: config }],
        });
    });

    describe('redraws', () => {
        // The point of the panel's own redraw: a reading must not make Angular check the page.
        it('draws a reading raised outside the Angular zone without entering the zone', () => {
            const a = fileDescriptor('a.bin');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.bin'));
            progress.objectStarted(a, 'a.bin', object('a.bin', 4_000_000));
            build();
            const zone = TestBed.inject(NgZone);
            let entered = 0;
            const watching = zone.onUnstable.subscribe(() => entered++);

            zone.runOutsideAngular(() => {
                progress.objectProgress(a, 'a.bin', 2_000_000);
                redraw();
            });
            watching.unsubscribe();

            expect(entered).toBe(0);
            expect(text('[data-testid="transfer-bytes-a.bin"]')).toContain('of');
        });

        it('makes one redraw of any number of readings', () => {
            const a = fileDescriptor('a.bin');
            progress.addItem(a);
            progress.objectStarted(a, 'a.bin', object('a.bin', 4_000_000));
            build();
            redraw();
            const draw = vi.spyOn(fixture.componentInstance, 'draw');

            for (let i = 1; i <= 50; i++) {
                progress.objectProgress(a, 'a.bin', i * 10_000);
            }
            redraw();

            expect(draw).toHaveBeenCalledTimes(1);
        });

        it('stops redrawing once destroyed', () => {
            const a = fileDescriptor('a.bin');
            progress.addItem(a);
            build();
            fixture.destroy();

            progress.objectStarted(a, 'a.bin', object('a.bin'));

            expect(clock.pending).toBe(0);
        });

        it('titles the dialog, and retitles it only when the title changes', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            build();

            expect(config.header).toBe('Copying a.txt to photos/');

            progress.objectCompleted(a, 'a.txt');
            redraw();

            expect(config.header).toBe('Copied a.txt to photos/');
        });
    });

    // Guards the trackBy itself: two children can share a display name, and keying on it
    // pairs DOM rows to the wrong record when failed-first reorders them.
    it('tracks folder children by a key that survives a name collision', () => {
        const descriptor = fileDescriptor('docs/', true);
        progress.addItem(descriptor);
        progress.objectListed(descriptor, 'docs/');
        progress.objectListed(descriptor, 'docs/docs/');
        build();

        const [first, second] = progress.foldersProgress[0].children;
        expect(first.name).toBe(second.name);
        expect(panel().trackChild(0, first)).not.toBe(panel().trackChild(1, second));
    });

    it('renders a folder row and reveals its children on expand', () => {
        const descriptor = fileDescriptor('docs/', true);
        progress.addItem(descriptor);
        progress.objectListed(descriptor, 'docs/a.txt');
        build();

        expect(el('[data-testid="transfer-folder-toggle-docs"]')).toBeTruthy();
        expect(el('[data-testid="transfer-folder-toggle-docs"]')!.getAttribute('aria-expanded')).toBe('false');
        expect(fixture.nativeElement.textContent).not.toContain('a.txt');

        click('[data-testid="transfer-folder-toggle-docs"]');

        expect(fixture.nativeElement.textContent).toContain('a.txt');
    });

    it('says the folder is still being listed, and the bar claims no share until it is', () => {
        const descriptor = fileDescriptor('docs/', true);
        progress.addItem(descriptor);
        progress.objectListed(descriptor, 'docs/a.txt');
        build();

        expect(text('[data-testid="transfer-folder-toggle-docs"]')).toBe('docs/0 done · 1 found so far');
        expect(text('[data-testid="transfer-overall-counts"]')).toBe('0 copied · 1 found so far, still listing');
        expect(el('[data-testid="transfer-overall-bar"]')!.hasAttribute('aria-valuenow')).toBe(false);

        progress.listingDone(BATCH, 'docs/');
        redraw();

        expect(text('[data-testid="transfer-folder-toggle-docs"]')).not.toContain('so far');
        expect(el('[data-testid="transfer-overall-bar"]')!.getAttribute('aria-valuenow')).toBe('0');
    });

    it('renders a failed child row with its reason', () => {
        const descriptor = fileDescriptor('docs/', true);
        progress.addItem(descriptor);
        progress.objectListed(descriptor, 'docs/bad.txt');
        progress.objectFailed(descriptor, 'docs/bad.txt', { message: 'Access Denied' });
        progress.listingDone(BATCH, 'docs/');
        build();
        click('[data-testid="transfer-folder-toggle-docs"]');

        expect(el('[data-testid="transfer-failed-bad.txt"]')).toBeTruthy();
        expect(text('[data-testid="transfer-error-bad.txt"]')).toContain('Access Denied');
    });

    it('shows why a folder listing failed', () => {
        const descriptor = fileDescriptor('docs/', true);
        progress.addItem(descriptor);
        progress.listingFailed(BATCH, 'docs/', { message: 'Access Denied' });
        build();

        expect(text('[data-testid="transfer-folder-error-docs"]')).toContain('Access Denied');
    });

    describe('the header', () => {
        it('reads "N of M objects copied"', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectCompleted(a, 'a.txt');
            build();

            expect(text('[data-testid="transfer-overall-counts"]')).toBe('1 of 2 objects copied');
        });

        it('says renamed when the panel holds only renames', () => {
            const a = { ...fileDescriptor('a.txt'), targetName: 'b.txt', rename: true } as CopyMoveFileDescriptor;
            progress.addItem(a);
            progress.addItem({ ...fileDescriptor('c.txt'), targetName: 'd.txt', rename: true } as CopyMoveFileDescriptor);
            progress.objectCompleted(a, 'a.txt');
            build();

            expect(text('[data-testid="transfer-overall-counts"]')).toContain('objects renamed');
        });

        it('adds what failed and what was skipped, and leaves them out when nothing was', () => {
            const a = fileDescriptor('a.txt');
            const b = fileDescriptor('b.txt');
            const c = fileDescriptor('c.txt');
            progress.addItem(a);
            progress.addItem(b);
            progress.addItem(c);
            progress.objectCompleted(a, 'a.txt');
            build();
            expect(text('[data-testid="transfer-overall-counts"]')).toBe('1 of 3 objects copied');

            progress.objectFailed(b, 'b.txt', { message: 'boom' });
            progress.objectCompleted(c, 'c.txt', true);
            redraw();

            expect(text('[data-testid="transfer-overall-counts"]')).toBe('1 of 3 objects copied, 1 skipped, 1 failed');
        });

        it('paints the failed share red inside the bar', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            build();
            expect(el('[data-testid="transfer-overall-bar"] .fail-seg')).toBeNull();

            progress.objectFailed(a, 'a.txt', { message: 'boom' });
            redraw();

            expect(el('[data-testid="transfer-overall-bar"] .fail-seg')!.style.width).toBe('50%');
        });

        it('says a lone object\'s bytes instead of "0 of 1 objects"', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 2_000_000);
            build();

            expect(text('[data-testid="transfer-overall-counts"]')).toBe('2 of 4 MB copied');
        });

        it('swaps the bar for "Copy complete" once everything is copied', () => {
            const a = fileDescriptor('a.txt');
            const b = fileDescriptor('b.txt');
            progress.addItem(a);
            progress.addItem(b);
            progress.objectCompleted(a, 'a.txt');
            build();
            expect(el('[data-testid="transfer-overall-complete"]')).toBeNull();

            progress.objectCompleted(b, 'b.txt');
            redraw();

            expect(text('[data-testid="transfer-overall-complete"]')).toBe('Copy complete');
            expect(el('[data-testid="transfer-overall-bar"]')).toBeNull();
            expect(text('[data-testid="transfer-overall-counts"]')).toBe('2 objects copied');
        });

        // The title then speaks of the delete, so a green check under it would contradict it.
        it('does not say complete while a folder delete runs, nor after one failed', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.objectCompleted(a, 'a.txt');
            const row = progress.deletionStarted('old');
            build();
            expect(el('[data-testid="transfer-overall-complete"]')).toBeNull();

            progress.deletionSettled(row, { error: new Error('Access denied.') });
            redraw();

            expect(el('[data-testid="transfer-overall-complete"]')).toBeNull();
        });

        it('does not say complete when everything was skipped', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.objectCompleted(a, 'a.txt', true);
            build();

            expect(el('[data-testid="transfer-overall-complete"]')).toBeNull();
        });

        it('counts no bytes of a failed object as copied', () => {
            const a = fileDescriptor('a.txt');
            const b = fileDescriptor('b.txt');
            progress.addItem(a);
            progress.addItem(b);
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 4_000_000);
            progress.objectCompleted(a, 'a.txt');
            progress.objectStarted(b, 'b.txt', object('b.txt', 4_000_000));
            progress.objectProgress(b, 'b.txt', 3_000_000);
            progress.objectFailed(b, 'b.txt', { message: 'Network error' });
            build();

            expect(text('[data-testid="transfer-overall-bytes"]')).toBe('4 of 8 MB');
        });

        it('counts neither a skipped object\'s bytes as copied nor as still to copy', () => {
            const a = fileDescriptor('a.txt');
            const b = fileDescriptor('b.txt');
            progress.addItem(a);
            progress.addItem(b);
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 4_000_000);
            progress.objectCompleted(a, 'a.txt');
            progress.objectStarted(b, 'b.txt', object('b.txt', 4_000_000));
            progress.objectCompleted(b, 'b.txt', true);
            build();

            expect(text('[data-testid="transfer-overall-bytes"]')).toBe('4 MB');
        });

        it('never shows more bytes than an object holds', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 5_200_000);
            build();

            expect(text('[data-testid="transfer-overall-bytes"]')).toMatch(/^4 of /);
        });

        it('shows a rename\'s rows without bytes or a byte rate', () => {
            const a = { ...fileDescriptor('a.txt'), targetName: 'b.txt', rename: true } as CopyMoveFileDescriptor;
            progress.addItem(a);
            progress.addItem({ ...fileDescriptor('c.txt'), targetName: 'd.txt', rename: true } as CopyMoveFileDescriptor);
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 2_000_000);
            build();

            expect(el('[data-testid="transfer-bytes-a.txt"]')).toBeNull();
            expect(text('[data-testid="upload-group-queued"]')).not.toContain('MB');
        });

        it('shows no bytes for a rename', () => {
            const a = { ...fileDescriptor('a.txt'), targetName: 'b.txt', rename: true } as CopyMoveFileDescriptor;
            progress.addItem(a);
            progress.addItem({ ...fileDescriptor('c.txt'), targetName: 'd.txt', rename: true } as CopyMoveFileDescriptor);
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 4_000_000);
            progress.objectCompleted(a, 'a.txt');
            build();

            expect(el('[data-testid="transfer-overall-bytes"]')).toBeNull();
        });

        it('gives a folder not started its size alone', () => {
            const folder = fileDescriptor('docs/', true);
            progress.addItem(folder);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectListed(folder, 'docs/a.txt', 2_000_000);
            progress.listingDone(BATCH, 'docs/');
            build();

            expect(text('[data-testid="transfer-folder-toggle-docs"]')).toBe('docs/0 of 1 objects · 2 MB');
        });

        it('shows the bytes moved, as the upload panel does', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 2_000_000);
            build();

            expect(text('[data-testid="transfer-overall-bytes"]')).toMatch(/ of .*MB/);
        });

        it('shows the speed and the time left', () => {
            let at = 1_000;
            progress.now = () => at;
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.objectStarted(a, 'a.txt', object('a.txt', 200_000_000));
            at = 2_000;
            progress.objectProgress(a, 'a.txt', 2_000_000);
            build();

            expect(text('[data-testid="transfer-overall-rate"]')).toContain('about 2 min left');
        });
    });

    describe('rows', () => {
        it('shows a lone object in the header alone, until it fails', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 1_000_000);
            build();

            expect(el('[data-testid="upload-group-toggle-inProgress"]')).toBeNull();

            progress.objectFailed(a, 'a.txt', { message: 'boom' });
            redraw();

            expect(el('[data-testid="transfer-failed-a.txt"]')).toBeTruthy();
        });

        it('shows how far an object has got, and its bar from the first reading', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectStarted(a, 'a.txt', object('a.txt', 4_000_000));
            progress.objectProgress(a, 'a.txt', 0);
            build();

            expect(el('[data-testid="transfer-bytes-a.txt"]')).toBeTruthy();
            expect(el('.mini [style*="width"]')).toBeTruthy();
        });

        it('shows a folder\'s bar only once one of its objects starts', () => {
            const folder = fileDescriptor('docs/', true);
            progress.addItem(folder);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectListed(folder, 'docs/a.txt', 100);
            progress.listingDone(BATCH, 'docs/');
            build();
            const bar = () => el('[data-testid="transfer-folder-toggle-docs"] .mini');
            expect(bar()).toBeNull();

            progress.objectStarted(folder, 'docs/a.txt', object('docs/a.txt', 100));
            redraw();

            expect(bar()).toBeTruthy();
        });

        it('leaves a failed listing\'s count out of its row and its group', () => {
            progress.addItem(fileDescriptor('docs/', true));
            progress.addItem(fileDescriptor('b.txt'));
            progress.listingFailed(BATCH, 'docs/', { message: 'Access Denied' });
            build();

            expect(text('[data-testid="upload-group-toggle-failed"]')).toBe('Failed');
            expect(text('[data-testid="transfer-folder-toggle-docs"]')).toBe('docs/');
        });

        it('says how much has moved where the size is unknown', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectStarted(a, 'a.txt', object('a.txt', 0));
            progress.objectProgress(a, 'a.txt', 2_000_000);
            build();

            expect(text('[data-testid="transfer-bytes-a.txt"]')).toContain('so far');
            expect(el('.mini .stripes')).toBeTruthy();
        });

        it('shows no byte figures for a copy that reports none', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectStarted(a, 'a.txt', object('a.txt'));
            build();

            expect(el('[data-testid="transfer-bytes-a.txt"]')).toBeNull();
        });

        it('files a skipped object under Skipped, with its reason', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectCompleted(a, 'a.txt', true);
            build();

            expect(text('[data-testid="upload-group-skipped"]')).toContain('Already at the destination');
        });

        it('files a folder whose every object was skipped under Skipped, without a done check', () => {
            const folder = fileDescriptor('docs/', true);
            progress.addItem(folder);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectListed(folder, 'docs/a.txt');
            progress.listingDone(BATCH, 'docs/');
            progress.objectCompleted(folder, 'docs/a.txt', true);
            build();

            expect(el('[data-testid="upload-group-skipped"] [data-testid="transfer-folder-toggle-docs"]')).toBeTruthy();
            expect(el('[data-testid="transfer-dir-done"]')).toBeNull();
        });

        it('says a queued retry is retrying', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectFailed(a, 'a.txt', { message: 'Network error' });
            progress.objectFailed(progress.filesProgress[1].descriptor, 'b.txt', { message: 'Network error' });
            progress.retryAllFailed();
            build();

            expect(text('[data-testid="upload-group-queued"]')).toContain('Retrying');
        });

        it('calls the finished group by what was done', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.addItem(fileDescriptor('b.txt'));
            progress.objectCompleted(a, 'a.txt');
            build();

            expect(text('[data-testid="upload-group-toggle-uploaded"]')).toContain('Copied');
        });

        it('shows the first rows of a long group, and more on request', () => {
            for (let i = 0; i < PANEL_PAGE + 5; i++) {
                progress.addItem(fileDescriptor(`f${i}.txt`));
            }
            build();

            const rows = () => fixture.nativeElement.querySelectorAll('[data-testid="upload-group-queued"] .row').length;
            expect(rows()).toBe(PANEL_PAGE);

            click('[data-testid="upload-group-queued"] .more');

            expect(rows()).toBe(PANEL_PAGE + 5);
        });

        it('keeps a long name\'s extension when the name is cut', () => {
            const name = 'quarterly-report-2026-q3-board-review-final-version.xlsx';
            progress.addItem(fileDescriptor(name));
            progress.addItem(fileDescriptor('b.txt'));
            build();

            const shown = fixture.nativeElement.querySelector(`.name[title="${name}"]`) as HTMLElement;
            expect(shown.querySelector('.tail')!.textContent).toBe('.xlsx');
            expect(shown.querySelector('.head')!.textContent).toBe('quarterly-report-2026-q3-board-review-final-version');
        });
    });

    describe('retry and close', () => {
        it('offers no retry while a transfer is still running', () => {
            const a = fileDescriptor('a.txt');
            const b = fileDescriptor('b.txt');
            progress.addItem(a);
            progress.addItem(b);
            progress.objectStarted(b, 'b.txt', object('b.txt'));
            progress.objectFailed(a, 'a.txt', { message: 'boom' });
            build();

            expect(el('[data-testid="transfer-retry-failed"]')).toBeNull();
        });

        it('offers retry once a failure has settled, counting only what retrying could fix', () => {
            const a = fileDescriptor('a.txt');
            const b = fileDescriptor('b.txt');
            const c = fileDescriptor('c.txt');
            progress.addItem(a);
            progress.addItem(b);
            progress.addItem(c);
            progress.objectFailed(a, 'a.txt', { message: 'connection dropped' });
            progress.objectFailed(b, 'b.txt', { message: 'Access Denied', status: 403 });
            progress.objectCompleted(c, 'c.txt');
            build();

            expect(text('[data-testid="transfer-retry-failed"]')).toContain('Retry failed (1)');
            expect(text('[data-testid="transfer-error-b.txt"]')).toContain('check bucket permissions');
        });

        it('asks the model to retry when clicked', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            progress.objectFailed(a, 'a.txt', { message: 'boom' });
            build();
            vi.spyOn(progress, 'retryAllFailed').mockImplementation(() => undefined);

            click('[data-testid="transfer-retry-failed"]');

            expect(progress.retryAllFailed).toHaveBeenCalled();
        });

        it('offers Stop copying while work is pending, and Close once it settles', () => {
            const a = fileDescriptor('f.txt');
            progress.addItem(a);
            build();

            expect(text('[data-testid="transfer-progress-close"]')).toBe('Stop copying');

            progress.objectCompleted(a, 'f.txt');
            redraw();

            expect(text('[data-testid="transfer-progress-close"]')).toBe('Close');
        });

        it('announces a second finish worded like the first', () => {
            let at = 1_000;
            progress.now = () => at;
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            build();
            progress.objectCompleted(a, 'a.txt');
            redraw();
            at += 60_000;

            const again = fileDescriptor('a.txt', false, 'batch-2');
            progress.addItem(again);
            redraw();
            expect(text('[role="status"]')).toBe('');

            progress.objectCompleted(again, 'a.txt');
            redraw();
            expect(text('[role="status"]')).toBe('Copied a.txt to photos/');
        });

        it('announces the outcome once, when the work settles', () => {
            const a = fileDescriptor('a.txt');
            progress.addItem(a);
            build();
            expect(text('[role="status"]')).toBe('');

            progress.objectCompleted(a, 'a.txt');
            redraw();

            expect(text('[role="status"]')).toBe('Copied a.txt to photos/');
        });
    });

    it('says where each item goes when they go to several places', () => {
        const photos = fileDescriptor('a.txt');
        const docs = { ...fileDescriptor('b.txt'), destinationPrefix: 'docs/' } as CopyMoveFileDescriptor;
        progress.addItem(photos);
        progress.addItem(docs);
        build();

        const dests = Array.from(fixture.nativeElement.querySelectorAll('.dest') as NodeListOf<HTMLElement>)
            .map(dest => dest.textContent!.trim());
        expect(dests).toEqual(['to photos/', 'to docs/']);
        expect(config.header).toBe('Copying 2 items to 2 places');
    });

    it('offers to stop a folder delete that can stop, and Close once it has ended', () => {
        const row = progress.deletionStarted('old');
        row.stop = () => undefined;
        build();
        expect(fixture.componentInstance.closeLabel).toBe('Stop deleting');

        progress.deletionSettled(row, { deleted: 3 });
        redraw();
        expect(fixture.componentInstance.closeLabel).toBe('Close');
    });

    it('shows a failed folder delete with its reason', () => {
        const row = progress.deletionStarted('old');
        progress.deletionSettled(row, { error: new Error('Access denied.') });
        build();

        expect(text('.error')).toBe('Access denied.');
    });

    describe('on a phone', () => {
        beforeEach(() => { config.data.collapsible = true; });

        // A panel of folder deletes has no header to unfold it from, so it never folds.
        it('shows folder deletes, which have no header to unfold from', () => {
            progress.deletionStarted('old');
            build();

            expect(el('[data-testid="transfer-deletion-old"]')).toBeTruthy();
        });

        it('opens folded to its header, and unfolds on request', () => {
            progress.addItem(fileDescriptor('a.txt'));
            progress.addItem(fileDescriptor('b.txt'));
            build();

            expect(el('[data-testid="upload-group-toggle-queued"]')).toBeNull();

            click('[data-testid="transfer-panel-fold"]');

            expect(el('[data-testid="upload-group-toggle-queued"]')).toBeTruthy();
        });
    });

    it('routes Escape to the close request', () => {
        build();

        fixture.componentInstance.onEscape();

        expect(closeRequestSpy).toHaveBeenCalled();
    });

    // Reparents the host under a .p-dialog at a chosen z-index, which is the only thing
    // isTopmostOverlay() reads. Returned so the caller can detach it again.
    function hostInDialogAt(zIndex: number): HTMLElement {
        const dialog = document.createElement('div');
        dialog.className = 'p-dialog';
        dialog.style.zIndex = String(zIndex);
        document.body.appendChild(dialog);
        dialog.appendChild(fixture.nativeElement);
        return dialog;
    }

    it('closes on Escape while the panel is the topmost overlay', () => {
        build();
        const dialog = hostInDialogAt(ZIndexUtils.getCurrent());
        try {
            fixture.componentInstance.onEscape();

            expect(closeRequestSpy).toHaveBeenCalled();
        }
        finally {
            dialog.remove();
        }
    });

    it('ignores Escape while another overlay is stacked above the panel', () => {
        build();
        // Below the current top, not above: PrimeNG allocates the panel's own z-index
        // from that same counter, so a panel above getCurrent() cannot occur.
        const dialog = hostInDialogAt(ZIndexUtils.getCurrent() - 1);
        try {
            fixture.componentInstance.onEscape();

            expect(closeRequestSpy).not.toHaveBeenCalled();
        }
        finally {
            dialog.remove();
        }
    });
});
