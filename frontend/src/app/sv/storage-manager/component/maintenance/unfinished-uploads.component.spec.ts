import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ConfirmationService } from 'primeng/api';
import { SelectButtonModule } from 'primeng/selectbutton';
import { TableModule } from 'primeng/table';
import { AllRowsCheckboxComponent, RowCheckboxComponent } from '../../../common/components/table-checkbox/table-checkbox.component';
import { NgxFilesizeModule } from 'ngx-filesize';
import { UnfinishedUploadsComponent } from './unfinished-uploads.component';
import { UploadRow } from './upload-row';
import { spyObj } from '../../../../../testing/spy-obj';

describe('UnfinishedUploadsComponent', () => {
    let fixture: ComponentFixture<UnfinishedUploadsComponent>;
    let component: UnfinishedUploadsComponent;
    let confirmation: MockedObject<ConfirmationService>;

    const row = (over: Partial<UploadRow>): UploadRow => ({
        bucket: 'media', key: 'k', uploadId: 'u', initiated: '2026-09-01T00:00:00Z',
        ageDays: 10, ageHours: 240, stale: true, recent: false, uploadingNow: false, ...over,
    });
    const rows = [
        row({ uploadId: 'old', key: 'old.mp4', parts: { partCount: 4, bytes: 4096 } }),
        row({ uploadId: 'new', key: 'new.mp4', ageDays: 0, ageHours: 3, stale: false, recent: true }),
        row({ uploadId: 'live', key: 'live.mp4', ageDays: 0, ageHours: 0, stale: false, recent: true, uploadingNow: true }),
    ];

    beforeEach(async () => {
        confirmation = spyObj<ConfirmationService>('ConfirmationService', ['confirm']);
        await TestBed.configureTestingModule({
            declarations: [UnfinishedUploadsComponent],
            imports: [TableModule, FormsModule, SelectButtonModule, NgxFilesizeModule, RowCheckboxComponent, AllRowsCheckboxComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [{ provide: ConfirmationService, useValue: confirmation }],
        }).compileComponents();
        fixture = TestBed.createComponent(UnfinishedUploadsComponent);
        component = fixture.componentInstance;
        component.rows = rows;
        fixture.detectChanges();
    });

    it('counts the filter options and shows only stale rows under that filter', () => {
        expect(component.filterOptions.map(o => o.label)).toEqual(['All (3)', 'Older than 7 days (1)']);

        component.filter = 'stale';

        expect(component.visibleRows.map(r => r.uploadId)).toEqual(['old']);
    });

    it('keeps the filter options and visible rows stable across change detection so PrimeNG does not recreate the option nodes mid-click', () => {
        const options = component.filterOptions;
        const visible = component.visibleRows;

        fixture.detectChanges();
        fixture.detectChanges();

        expect(component.filterOptions).toBe(options);
        expect(component.visibleRows).toBe(visible);

        component.filter = 'stale';
        fixture.detectChanges();

        expect(component.visibleRows.map(r => r.uploadId)).toEqual(['old']);
    });

    it('keeps an upload in flight out of both bulk sets and off the selection', () => {
        expect(component.staleRows.map(r => r.uploadId)).toEqual(['old']);
        expect(component.isSelectable({ data: rows[2] })).toBe(false);
        expect(component.isSelectable({ data: rows[1] })).toBe(true);

        component.selected = [rows[1], rows[2]];
        component.confirmAbort(component.selected);

        expect(vi.mocked(confirmation.confirm).mock.lastCall[0].header).toBe('Abort 1 unfinished upload?');
    });

    it('lists the attempted keys, the measured total and the recent warning in the confirm text', () => {
        component.confirmAbort([rows[0], rows[1]]);

        const options = vi.mocked(confirmation.confirm).mock.lastCall[0];
        expect(options.header).toBe('Abort 2 unfinished uploads?');
        expect(options.message).toContain('old.mp4 (4.1 kB)');
        expect(options.message).toContain('new.mp4 (not measured)');
        expect(options.message).toContain('about 4.1 kB');
        expect(options.message).toContain('are discarded');
        expect(options.message).not.toContain('deleted');
        expect(options.message).toContain('1 of these started in the last 24 hours');
        expect(options.message).toContain('Files already in the bucket are not touched.');
        expect(options.acceptLabel).toBe('Abort 2 uploads');
        expect(options.rejectLabel).toBe('Keep them');
    });

    it('names a scoped connection\'s key the way the page shows it', () => {
        const scoped = row({ uploadId: 'scoped', key: 'team/old.mp4', displayKey: 'old.mp4' });
        component.rows = [...rows, scoped];

        component.confirmAbort([scoped]);

        const message = vi.mocked(confirmation.confirm).mock.lastCall[0].message;
        expect(message).toContain('old.mp4 (not measured)');
        expect(message).not.toContain('team/old.mp4');
    });

    it('emits exactly the confirmed rows on accept', () => {
        let emitted: UploadRow[] = [];
        component.abortUploads.subscribe(r => emitted = r);
        component.confirmAbort([rows[0]]);

        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

        expect(emitted.map(r => r.uploadId)).toEqual(['old']);
    });

    it('keeps a selection through a measure, holding the fresh rows rather than the old objects', () => {
        component.selected = [rows[1]];

        component.rows = rows.map(r => r.uploadId === 'new' ? { ...r, parts: { partCount: 2, bytes: 2048 } } : { ...r });

        expect(component.selected.map(r => r.uploadId)).toEqual(['new']);
        expect(component.selected[0]).not.toBe(rows[1]);
        expect(component.selected[0].parts).toEqual({ partCount: 2, bytes: 2048 });
    });

    it('drops a selected row the next listing no longer has', () => {
        component.selected = [rows[0], rows[1]];

        component.rows = [rows[1], rows[2]];

        expect(component.selected.map(r => r.uploadId)).toEqual(['new']);
    });

    it('leaves out a row that started uploading after it was picked', () => {
        let emitted: UploadRow[] = [];
        component.abortUploads.subscribe(r => emitted = r);
        const picked = [rows[0], rows[1]];

        component.rows = rows.map(r => r.uploadId === 'new' ? { ...r, uploadingNow: true } : r);
        component.confirmAbort(picked);
        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

        expect(picked[1].uploadingNow).toBe(false);
        expect(emitted.map(r => r.uploadId)).toEqual(['old']);
    });

    it('asks the page to measure a row', () => {
        let measured: UploadRow | undefined;
        component.measure.subscribe(r => measured = r);

        component.requestMeasure(rows[1]);

        expect(measured?.uploadId).toBe('new');
    });
});
