import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, Validators } from '@angular/forms';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConnectionIssueReportService } from '../../service/connection-issue-report.service';
import { backendHostLabel } from '../../../../service/backend-url';
import { ConnectionIssueReportDraft } from '../../common/connection-report';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ClipboardService } from '../../../../service/clipboard.service';

@Component({
    selector: 'app-connection-report',
    templateUrl: './connection-report.component.html',
    styleUrls: ['./connection-report.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ConnectionReportComponent {

    private formBuilder = inject(FormBuilder);
    private config = inject(DynamicDialogConfig);
    private dialogRef = inject(DynamicDialogRef);
    private reportService = inject(ConnectionIssueReportService);
    private analytics = inject(AnalyticsService);
    private clipboard = inject(ClipboardService);

    readonly draft: ConnectionIssueReportDraft = this.config.data.draft;
    private readonly scrubNote: (note: string) => string = this.config.data.scrubNote ?? ((note: string) => note);
    form = this.formBuilder.group({
        email: ['', [Validators.required, Validators.email]],
        note: ['', Validators.maxLength(2000)],
    });
    state: 'form' | 'sending' | 'sent' | 'failed' = 'form';
    previewCollapsed = true;
    reportId: string | null = null;
    failureMessage = '';
    /** `{ ...draft, contact }` — what send() actually puts on the wire. */
    previewJson = '';
    previewBytes = 0;

    constructor() {
        this.analytics.trackConnectionReportOpened();
        // The draft and the note scrubber are both fixed for this dialog's lifetime — the
        // dialog is modal, so the form the scrubber closes over cannot be edited behind it.
        this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.refreshPreview());
        this.refreshPreview();
    }

    private refreshPreview(): void {
        this.previewJson = JSON.stringify({ ...this.draft, contact: this.contact() }, null, 2);
        this.previewBytes = new Blob([this.previewJson]).size;
    }

    send(): void {
        if (!this.form.valid) {
            this.form.markAllAsTouched();
            return;
        }
        this.state = 'sending';
        this.reportService.send(this.draft, this.contact()).subscribe({
            next: result => {
                this.reportId = result?.reportId ?? this.draft.reportId;
                this.state = 'sent';
                const last = this.draft.attempts[this.draft.attempts.length - 1];
                this.analytics.trackConnectionReportSent(last?.error?.name ?? 'none', this.draft.attempts.length);
            },
            error: err => {
                this.state = 'failed';
                // Distinguish "we couldn't accept it" from "try again" — an HttpErrorResponse
                // with a status is not a connectivity problem and must not say it is.
                const status: number | undefined = err?.status;
                if (err?.message === 'permission-denied') {
                    this.failureMessage = `Stream Vessel needs permission to reach ${backendHostLabel()} to send this.`;
                    this.analytics.trackConnectionReportFailed('permission-denied');
                } else if (status) {
                    this.failureMessage = 'We couldn\'t accept the report. Copy it below and send it to us instead.';
                    this.analytics.trackConnectionReportFailed(`http-${status}`);
                } else {
                    this.failureMessage = 'Check your internet connection and try again — or copy the report and send it to us yourself.';
                    this.analytics.trackConnectionReportFailed('network');
                }
            },
        });
    }

    retry(): void {
        this.state = 'form';
        this.send();
    }

    copyReport(): void {
        void this.clipboard.copy(this.previewJson, 'Report copied');
    }

    close(): void {
        this.dialogRef.close({ sent: this.state === 'sent' });
    }

    private contact(): { email: string; note?: string } {
        const { email, note } = this.form.value;
        const scrubbed = note ? this.scrubNote(note) : '';
        return scrubbed ? { email, note: scrubbed } : { email };
    }
}
