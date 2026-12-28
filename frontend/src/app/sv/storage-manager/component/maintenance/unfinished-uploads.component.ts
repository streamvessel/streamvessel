import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { ConfirmationService } from 'primeng/api';
import { formatBytes } from '../../common/format-bytes';
import { RECENT_UPLOAD_HOURS, STALE_UPLOAD_DAYS } from '../../common/stale-upload';
import { ageLabel, UploadRow } from './upload-row';

type Filter = 'all' | 'stale';

const LISTED_KEYS = 5;

/** Bucket and upload id together: an upload id is only unique within its bucket. */
function rowId(row: UploadRow): string {
    return `${row.bucket}/${row.uploadId}`;
}

/** The same rows as the caller holds, taken from `rows` instead: p-table hands back the
 *  objects it rendered when the user clicked, and every rows update builds new ones. A row
 *  that is no longer listed is dropped. */
function resolveAgainst(rows: UploadRow[], wanted: UploadRow[]): UploadRow[] {
    const byId = new Map(rows.map(row => [rowId(row), row]));
    return wanted.map(row => byId.get(rowId(row))).filter(row => !!row);
}

@Component({
    selector: 'app-unfinished-uploads',
    templateUrl: './unfinished-uploads.component.html',
    styleUrls: ['./unfinished-uploads.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class UnfinishedUploadsComponent {
    /** Off in the page's per-bucket panel, where every row is the same bucket. */
    @Input() showBucket = true;
    @Output() measure = new EventEmitter<UploadRow>();
    /** Exactly the rows the user confirmed. Never one that is uploading now. */
    @Output() abortUploads = new EventEmitter<UploadRow[]>();

    selected: UploadRow[] = [];
    readonly staleDays = STALE_UPLOAD_DAYS;
    readonly ageLabel = ageLabel;

    /**
     * Derived once per real input change, never per change detection. A getter here
     * hands PrimeNG's SelectButton a new `options` array on every pass, and its plain
     * `*ngFor` then destroys and recreates the option nodes, including the one the
     * user is pressing, whose `(focus)` handler triggered the pass. The mouseup lands
     * on a replacement node, so the browser fires `click` on the container instead and
     * the selection never happens. `[value]` on the table has the same shape of bug.
     */
    filterOptions: { label: string; value: Filter }[] = [];
    visibleRows: UploadRow[] = [];
    /** The bulk set: stale and not this app's own transfer. */
    staleRows: UploadRow[] = [];

    private innerRows: UploadRow[] = [];
    private innerFilter: Filter = 'all';

    constructor(private confirmation: ConfirmationService) {
        this.project();
    }

    @Input()
    set rows(value: UploadRow[]) {
        this.innerRows = value ?? [];
        this.project();
    }

    get rows(): UploadRow[] {
        return this.innerRows;
    }

    set filter(value: Filter) {
        this.innerFilter = value;
        this.project();
    }

    get filter(): Filter {
        return this.innerFilter;
    }

    isSelectable = (event: { data: UploadRow }): boolean => !event.data.uploadingNow;

    trackByUploadId(_index: number, row: UploadRow): string {
        return rowId(row);
    }

    requestMeasure(row: UploadRow): void {
        this.measure.emit(row);
    }

    confirmAbort(rows: UploadRow[]): void {
        // Whatever the caller holds may predate the current rows: abort what is listed now.
        const attempted = resolveAgainst(this.innerRows, rows).filter(r => !r.uploadingNow);
        if (!attempted.length) {
            return;
        }
        const noun = attempted.length === 1 ? 'upload' : 'uploads';
        this.confirmation.confirm({
            header: `Abort ${attempted.length} unfinished ${noun}?`,
            message: this.confirmMessage(attempted),
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: `Abort ${attempted.length} ${noun}`,
            rejectLabel: 'Keep them',
            acceptButtonStyleClass: 'p-button-danger',
            accept: () => {
                this.abortUploads.emit(attempted);
                this.selected = [];
            },
        });
    }

    /** Recomputes the derived collections. Each keeps its reference until an input changes. */
    private project(): void {
        // Re-resolved, never cleared: a measure delivers a new array of new objects for the
        // same uploads, and clearing would drop the user's selection under their hands.
        this.selected = resolveAgainst(this.innerRows, this.selected);
        this.staleRows = this.innerRows.filter(r => r.stale && !r.uploadingNow);
        this.visibleRows = this.innerFilter === 'stale' ? this.innerRows.filter(r => r.stale) : this.innerRows;
        this.filterOptions = [
            { label: `All (${this.innerRows.length})`, value: 'all' },
            { label: `Older than ${STALE_UPLOAD_DAYS} days (${this.staleRows.length})`, value: 'stale' },
        ];
    }

    private confirmMessage(attempted: UploadRow[]): string {
        const measured = attempted.filter(r => r.parts);
        const bytes = measured.reduce((sum, r) => sum + r.parts.bytes, 0);
        const recent = attempted.filter(r => r.ageHours < RECENT_UPLOAD_HOURS).length;
        const listed = attempted.slice(0, LISTED_KEYS)
            .map(r => `${r.displayKey ?? r.key} (${r.parts ? formatBytes(r.parts.bytes) : 'not measured'})`);
        const more = attempted.length > LISTED_KEYS ? ` and ${attempted.length - LISTED_KEYS} more` : '';
        const partsSentence = measured.length > 0
            ? `Their uploaded parts, about ${formatBytes(bytes)} across the ${measured.length} measured, are discarded and cannot be resumed.`
            : 'Their uploaded parts are discarded and cannot be resumed.';
        const sentences = [
            partsSentence,
            'Files already in the bucket are not touched.',
            `${listed.join(', ')}${more}.`,
        ];
        if (recent > 0) {
            sentences.push(`${recent} of these started in the last ${RECENT_UPLOAD_HOURS} hours and may still be running in another tab, on another device, or by an agent.`);
        }
        return sentences.join(' ');
    }
}
