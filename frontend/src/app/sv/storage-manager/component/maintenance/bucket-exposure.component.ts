import { Component, DestroyRef, inject, Input, OnChanges, SimpleChanges, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { filter } from 'rxjs/operators';
import { BucketExposure, ExposureVerdict, UnknownReason } from '../../service/dto/bucket-exposure';
import { ExposureReport, MaintenanceService } from '../../service/maintenance.service';
import { ExposureSummary, MaintenanceResultStore, storedVerdict, touches } from '../../service/maintenance-result.store';
import { cappedNote, EXPOSURE_BADGE, noPublicMessage, publicMessage } from '../../common/exposure-wording';
import { S3Connection } from '../../service/dto/S3Connection';

/** §11's exact wording, keyed by verdict. */
const VERDICT_LABEL: Record<ExposureVerdict, string> = {
    public: 'Anyone can read',
    private: 'Only your keys',
    unknown: 'Could not check',
};

/** §11's reasons, as sentences. `status` has no code to splice in: `BucketExposure` never
 *  carries the raw HTTP status past `sanitizeExposure`, only the reason enum, so the
 *  parenthetical example in the spec ("(404)") has nothing here to read it from. */
const REASON_TEXT: Record<UnknownReason, string> = {
    blocked: 'The browser would not let us ask',
    timeout: 'No answer in 5 seconds',
    network: 'The host did not answer',
    empty: 'Nothing in the bucket to check',
    unsupported: 'This build cannot check this bucket',
    unaddressable: 'Could not tell where to ask',
    inconclusive: 'Something answered, but not this bucket',
    status: 'The bucket answered something unexpected',
};

export function verdictLabel(verdict: ExposureVerdict): string {
    return VERDICT_LABEL[verdict];
}

/** The bucket selector's badge colour, so a verdict reads the same everywhere. */
export function verdictSeverity(verdict: ExposureVerdict): typeof EXPOSURE_BADGE[ExposureVerdict]['severity'] {
    return EXPOSURE_BADGE[verdict].severity;
}

export function reasonText(reason: UnknownReason): string {
    return REASON_TEXT[reason];
}

/** The note column: one sentence per distinct reason across the two readings, listing before
 *  objects, never repeated when both share the same one. Empty when both readings are
 *  decided (neither is `unknown`). */
export function noteFor(bucket: BucketExposure): string {
    const reasons: UnknownReason[] = [];
    if (bucket.listing === 'unknown' && bucket.listingReason) {
        reasons.push(bucket.listingReason);
    }
    if (bucket.objects === 'unknown' && bucket.objectsReason && bucket.objectsReason !== bucket.listingReason) {
        reasons.push(bucket.objectsReason);
    }
    return reasons.map(reasonText).join('; ');
}

/** The Maintenance page's exposure card. Unlike the rest of the page, selecting a connection
 *  never triggers a probe here — it only reads the last stored summary. A live, per-bucket
 *  report exists only after this component's own "Check exposure" button has run (§10). */
@Component({
    selector: 'app-bucket-exposure',
    templateUrl: './bucket-exposure.component.html',
    styleUrls: ['./bucket-exposure.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class BucketExposureComponent implements OnChanges {
    @Input() connection: S3Connection | null = null;
    /** When set, only this bucket's reading is shown: the page's detail panel. The check
     *  itself still covers every bucket, because one press should answer for the whole list. */
    @Input() bucket: string | null = null;

    /** Set only by a page-triggered run (`check()`), never by selecting a connection. */
    report: ExposureReport | null = null;
    /** True while a later run failed at the connection level and `report` is the older,
     *  still-good one — mirrors MaintenanceComponent.reportIsOld. */
    reportIsOld = false;
    failure: ExposureReport['failure'] | null = null;
    /** What the store holds for this connection: read on selection and re-read whenever the
     *  record changes (a check in another tab, a connection save), so the detail's "Last result"
     *  agrees with the page's bucket list. Once `report` exists the live readings replace it on
     *  screen. */
    summary: ExposureSummary | null = null;
    /** True once the store read for the current connection has answered, so the empty state
     *  is only shown once we actually know there is nothing to show. */
    loaded = false;
    checking = false;
    readonly verdictLabel = verdictLabel;
    readonly verdictSeverity = verdictSeverity;
    readonly noteFor = noteFor;
    readonly publicMessage = publicMessage;
    readonly noPublicMessage = noPublicMessage;
    readonly cappedNote = cappedNote;

    private readonly destroyRef = inject(DestroyRef);
    private checkSubscription?: Subscription;

    constructor(private maintenance: MaintenanceService, private store: MaintenanceResultStore) {
        this.store.keyChanges$.pipe(
            filter(key => !!this.connection && touches(key, 'exposure', this.connection.connectionId)),
            takeUntilDestroyed(),
        ).subscribe(() => this.readSummary());
    }

    ngOnChanges(changes: SimpleChanges): void {
        if ('connection' in changes) {
            this.onConnectionChange();
        }
    }

    /** Runs every bucket of the selected connection — no `limit`, unlike the save-time check. */
    check(): void {
        const connection = this.connection;
        if (!connection) {
            return;
        }
        this.checking = true;
        this.failure = null;
        // A later connection choice supersedes a running check rather than being swallowed
        // by it, same shape as MaintenanceComponent.check(): unsubscribing cancels the old
        // connection's in-flight calls, and the ownership check below drops a report that
        // arrives for anything but the current selection.
        this.checkSubscription?.unsubscribe();
        this.checkSubscription = this.maintenance.checkExposure(connection, { trigger: 'page' })
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: report => {
                    if (report.connectionId !== this.connection?.connectionId) {
                        return;
                    }
                    this.checking = false;
                    if (report.failure) {
                        this.failure = report.failure;
                        this.reportIsOld = this.report !== null;
                        return;
                    }
                    this.failure = null;
                    this.reportIsOld = false;
                    this.report = report;
                },
                error: () => this.checking = false,
            });
    }

    /** The `'endpoint'` failure covers two readings an owner-only HTTP 404 cannot tell apart —
     *  `AuthService.getConnection` answers the same 404 whether the backend has not deployed
     *  this check yet or the connection is gone or not the caller's — so the copy does not
     *  invent a distinction the wire cannot support. Keep this in sync with §11 of the design
     *  spec, which carries the same sentence. */
    failureMessage(): string {
        return this.failure?.kind === 'endpoint'
            ? 'This connection could not be checked. It may be gone, not yours, or not available yet.'
            : `Could not list this connection's buckets. ${this.failure?.message ?? ''}`;
    }

    /** The readings on screen: every bucket's, or the one `bucket` names. */
    get visibleBuckets(): BucketExposure[] {
        const buckets = this.report?.buckets ?? [];
        return this.bucket ? buckets.filter(b => b.bucket === this.bucket) : buckets;
    }

    /** The stored reading for `bucket`, when no live report has replaced the store's. */
    get storedVerdict(): ExposureVerdict | undefined {
        return this.bucket ? storedVerdict(this.summary, this.bucket) : undefined;
    }

    private onConnectionChange(): void {
        this.checkSubscription?.unsubscribe();
        this.checking = false;
        this.report = null;
        this.failure = null;
        this.reportIsOld = false;
        this.summary = null;
        this.loaded = false;
        const connection = this.connection;
        if (!connection) {
            return;
        }
        this.readSummary();
    }

    /** Read-only: the store's last stored reading, never a probe of our own. */
    private readSummary(): void {
        const connection = this.connection;
        if (!connection) {
            return;
        }
        void this.store.getExposure(connection.connectionId).then(summary => {
            if (connection.connectionId !== this.connection?.connectionId) {
                return;
            }
            this.summary = summary ?? null;
            this.loaded = true;
        });
    }
}
