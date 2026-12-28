import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { of, throwError } from 'rxjs';
import { ConnectionReportComponent } from './connection-report.component';
import { ConnectionIssueReportService } from '../../service/connection-issue-report.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ClipboardService } from '../../../../service/clipboard.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('ConnectionReportComponent', () => {

    let fixture: ComponentFixture<ConnectionReportComponent>;
    let component: ConnectionReportComponent;
    let reportService: MockedObject<ConnectionIssueReportService>;
    let dialogRef: MockedObject<DynamicDialogRef>;

    const draft = {
        reportId: 'draft-uuid', schemaVersion: 1 as const, createdAt: '2026-08-18T10:00:00.000Z',
        client: { target: 'extension' as const, userAgent: 'ua', platform: 'p', language: 'en', timeZone: 'UTC', online: true },
        attempts: [{
                at: '2026-08-18T10:00:00.000Z', durationMs: 5, operation: 'test' as const, outcome: 'error' as const,
                connection: {} as any, error: { name: 'NoSuchBucket', message: 'no', fields: {} },
            }],
    };

    const scrubNote = (s: string) => s.split('S3cretV4lue').join('[redacted]');

    beforeEach(async () => {
        reportService = spyObj<ConnectionIssueReportService>('ConnectionIssueReportService', ['send']);
        dialogRef = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);

        await TestBed.configureTestingModule({
            declarations: [ConnectionReportComponent],
            imports: [ReactiveFormsModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ConnectionIssueReportService, useValue: reportService },
                { provide: DynamicDialogRef, useValue: dialogRef },
                { provide: DynamicDialogConfig, useValue: { data: { draft, scrubNote } } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', [
                    'trackConnectionReportOpened', 'trackConnectionReportSent', 'trackConnectionReportFailed'
                ]) },
                { provide: ClipboardService, useValue: spyObj<ClipboardService>('ClipboardService', ['copy']) },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(ConnectionReportComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('requires a valid email before sending', () => {
        component.form.patchValue({ email: 'not-an-email' });
        component.send();
        expect(reportService.send).not.toHaveBeenCalled();
    });

    // The expander is what makes the privacy claim evidence rather than an assertion.
    it('previews exactly what will be sent, including the contact', () => {
        component.form.patchValue({ email: 'u@e.com', note: 'hi' });
        fixture.detectChanges();
        const preview = JSON.parse(component.previewJson);
        expect(preview.contact).toEqual({ email: 'u@e.com', note: 'hi' });
        expect(preview.attempts[0].error.name).toBe('NoSuchBucket');
    });

    it('shows the reference id on success and closes with sent:true', () => {
        reportService.send.mockReturnValue(of({ reportId: 'abc-123' }));
        component.form.patchValue({ email: 'u@e.com' });
        component.send();
        expect(component.state).toBe('sent');
        expect(component.reportId).toBe('abc-123');
        component.close();
        expect(dialogRef.close).toHaveBeenCalledWith({ sent: true });
    });

    // The note is free text, typed after the raw form values are gone from the draft, and
    // it sits directly under the banner promising the secret never leaves the device.
    it('scrubs a secret pasted into the note, on the wire and in the preview', () => {
        reportService.send.mockReturnValue(of({ reportId: 'abc-123' }));
        component.form.patchValue({ email: 'u@e.com', note: 'I pasted S3cretV4lue by mistake' });
        fixture.detectChanges();

        expect(component.previewJson).not.toContain('S3cretV4lue');
        expect(JSON.parse(component.previewJson).contact.note).toBe('I pasted [redacted] by mistake');

        component.send();
        expect(reportService.send).toHaveBeenCalledWith(draft, { email: 'u@e.com', note: 'I pasted [redacted] by mistake' });
    });

    // The dialog is opened with closable:false and closeOnEscape:false, so a state with no
    // close control of its own strands the user.
    it('offers a way out of the failed state', () => {
        reportService.send.mockReturnValue(throwError(() => new Error('network')));
        component.form.patchValue({ email: 'u@e.com' });
        component.send();
        fixture.detectChanges();

        fixture.nativeElement.querySelector('[data-testid="report-failed-close"]').click();

        expect(dialogRef.close).toHaveBeenCalledWith({ sent: false });
    });

    it('keeps the typed note when sending fails', () => {
        reportService.send.mockReturnValue(throwError(() => new Error('network')));
        component.form.patchValue({ email: 'u@e.com', note: 'keep me' });
        component.send();
        expect(component.state).toBe('failed');
        expect(component.form.value.note).toBe('keep me');
    });
});
