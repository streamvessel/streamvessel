import { Component, DestroyRef, ElementRef, inject, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { maintenanceFor } from '../../../../service/maintenance-enabled';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { filter, toArray } from 'rxjs/operators';
import { MaintenanceReport, MaintenanceService, scopeFor, summarize, withoutUploads } from '../../service/maintenance.service';
import { ExposureSummary, MaintenanceResultStore, storedVerdict, touches } from '../../service/maintenance-result.store';
import { BucketSize } from '../../service/dto/bucket-size';
import { HistorySize, historyNeedsAttention } from '../../service/dto/history-size';
import { ExposureVerdict } from '../../service/dto/bucket-exposure';
import { InFlightUploadsService } from '../../service/in-flight-uploads.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { isS3Connection } from '../../service/dto/connection';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { connectionKindChip } from '../../common/connection-kind';
import { toRelativeKey } from '../../common/connection-scope';
import { formatBytes } from '../../common/format-bytes';
import { STALE_UPLOAD_DAYS } from '../../common/stale-upload';
import { sizeLabel } from '../../common/bucket-size-wording';
import { applyAbortOutcomes, toRows, UploadRow } from './upload-row';
import { BucketExposureComponent } from './bucket-exposure.component';

type BucketOutcome = MaintenanceReport['buckets'][number];
export type BucketTone = 'bad' | 'warn' | 'info' | 'none' | 'ok';

/** A tone's tag colour: one table, so a list entry's dot and its tag cannot disagree. */
const TONE_SEVERITY = {
    bad: 'danger', warn: 'warn', info: 'info', none: 'secondary', ok: 'success',
} as const satisfies Record<BucketTone, string>;

/** One entry of the bucket list: what the list shows and how urgent it is. */
export interface BucketItem {
    bucket: string;
    tone: BucketTone;
    /** Lower is more urgent: the list and the default selection both sort by it. */
    rank: number;
    label: string;
    severity: typeof TONE_SEVERITY[BucketTone];
    detail: string;
    /** The stored exposure reading, when the last check settled one for this bucket. */
    exposure?: ExposureVerdict;
}

/** The one place that decides what a bucket's status is, from the three checks the page
 *  holds: the upload report, the stored exposure reading and the stored size. Exposure comes
 *  first because a public bucket is the only finding that is a leak rather than a bill. */
export function bucketItem(outcome: BucketOutcome, rows: UploadRow[], verdict: ExposureVerdict | undefined,
                           size: BucketSize | undefined, history?: HistorySize): BucketItem {
    const stale = rows.filter(r => r.stale).length;
    const sizeText = size ? sizeLabel(size) : 'Size not measured';
    const uploadsText = outcome.status !== 'checked'
        ? 'Uploads not checked'
        : rows.length === 0 ? 'No unfinished uploads' : `${rows.length} unfinished ${rows.length === 1 ? 'upload' : 'uploads'}`;
    const item = (tone: BucketTone, rank: number, label: string): BucketItem => ({
        bucket: outcome.bucket, exposure: verdict, detail: `${sizeText} · ${uploadsText}`,
        tone, rank, label, severity: TONE_SEVERITY[tone],
    });
    if (verdict === 'public') {
        return item('bad', 0, 'Public');
    }
    if (stale > 0) {
        return item('warn', 1, `${stale} stale`);
    }
    // A bill that only grows: old versions past the threshold with no rule removing them.
    if (historyNeedsAttention(history)) {
        return item('warn', 1, 'History kept for ever');
    }
    if (outcome.status === 'unsupported') {
        return item('none', 2, 'Uploads not offered');
    }
    // A failed check is a finding of its own: the headline must not say nothing needs attention
    // over a bucket nobody could look into.
    if (outcome.status !== 'checked') {
        return item('warn', 2, 'Check failed');
    }
    if (rows.length > 0) {
        return item('info', 3, `${rows.length} unfinished`);
    }
    if (verdict === 'unknown') {
        return item('none', 4, 'Exposure unknown');
    }
    if (verdict === undefined) {
        return item('none', 5, 'Exposure not checked');
    }
    return item('ok', 6, 'Healthy');
}


@Component({
    selector: 'app-maintenance',
    templateUrl: './maintenance.component.html',
    styleUrls: ['./maintenance.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class MaintenanceComponent implements OnInit {
    connections: S3Connection[] = [];
    /** True once the listing has answered, either way. Until then the page says nothing about
     *  having no connections, or a "Set up your first connection" flash greets every visit. */
    loaded = false;
    accountFailed = false;
    selected: S3Connection | null = null;
    report: MaintenanceReport | null = null;
    /** True while a later check failed at the connection level and `report` is the older one. */
    reportIsOld = false;
    failure: MaintenanceReport['failure'] | null = null;
    checking = false;
    /** The bucket the detail panel shows. Follows the most urgent one until the user picks a
     *  bucket or acts in the panel; from then on kept, across re-checks and re-rankings, for as
     *  long as the connection still has it. */
    selectedBucket: string | null = null;
    /** Fields, not getters, for the same reason as `bucketNames`: the list and the uploads
     *  table are bound by reference, and `UnfinishedUploadsComponent` rebuilds its filter
     *  options on every new array — see its `project()`. */
    bucketItems: BucketItem[] = [];
    selectedRows: UploadRow[] = [];
    selectedOutcome: BucketOutcome | null = null;
    selectedItem: BucketItem | undefined;
    /** Buckets that are public, hold stale uploads or keep a large history for ever: the headline's count. */
    attention = 0;
    publicCount = 0;
    exposure: ExposureSummary | null = null;
    @ViewChild(BucketExposureComponent) exposureCard?: BucketExposureComponent;
    @ViewChild('detail') detail?: ElementRef<HTMLElement>;
    /** The buckets the last check found, for the size card — which lists nothing of its own.
     *  A field and not a getter: `[buckets]` is compared by reference, and a getter minting a new
     *  array on every pass would re-notify the card on every change-detection cycle. */
    bucketNames: string[] = [];
    readonly staleDays = STALE_UPLOAD_DAYS;
    readonly kindChip = connectionKindChip;

    private readonly destroyRef = inject(DestroyRef);
    private readonly layout = inject(LayoutService);
    private readonly server = inject(ServerFeatures);
    private checkSubscription?: Subscription;
    private innerRows: UploadRow[] = [];
    private sizes: Record<string, BucketSize> = {};
    private histories: Record<string, HistorySize> = {};
    /** Drops a store read that a later one has overtaken. */
    private storedReads = 0;
    /** True once the panel's bucket is settled: the user picked a bucket or acted on one, or the
     *  page chose the most urgent once both the check and the store read had landed. After that a
     *  re-ranking must not move it: a stored reading landing late, an exposure check, or an abort
     *  that drops the bucket down the list all leave the bucket the user is reading on screen. */
    private picked = false;
    /** True once the store read for the selected connection has landed, either way. */
    private storedLoaded = false;

    constructor(private maintenance: MaintenanceService,
                private connectionService: DynamicS3ConnectionService,
                private store: MaintenanceResultStore,
                private inFlight: InFlightUploadsService,
                private messages: AppMessagesService,
                private router: Router,
                private route: ActivatedRoute) {
    }

    ngOnInit(): void {
        // Mail, not state: read once, applied, then erased so a reload starts clean.
        const wanted = this.route.snapshot.queryParamMap.get('connection');
        this.connectionService.listConnections(false).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: listing => {
                this.loaded = true;
                this.accountFailed = listing.accountFailed;
                // An account connection's checks run on the server, which can switch them off.
                this.connections = listing.connections.filter(c => isS3Connection(c) && c.owned !== false
                    && maintenanceFor(this.server, c.type === ConnectionTypeEnum.cloud)) as S3Connection[];
                const match = wanted ? this.connections.find(c => c.connectionId === wanted) : undefined;
                if (match) {
                    this.selected = match;
                    this.readStored();
                    this.check();
                }
                if (wanted) {
                    void this.router.navigate([], {
                        relativeTo: this.route,
                        queryParams: { connection: null },
                        queryParamsHandling: 'merge',
                        replaceUrl: true,
                    }).catch(() => false);
                }
            },
            error: () => this.loaded = true,
        });
        this.inFlight.changes$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.refreshRows());
        // The exposure check and every size count write the store; the list re-reads it rather
        // than listening to the cards, so a reading from another tab lands here too.
        // Only this connection's exposure and size records matter here: the upload summary is
        // this page's own write, and a count elsewhere writes every few seconds.
        this.store.keyChanges$.pipe(
            filter(key => !!this.selected && (touches(key, 'exposure', this.selected.connectionId)
                || touches(key, 'size', this.selected.connectionId)
                || touches(key, 'history', this.selected.connectionId))),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => this.readStored());
    }

    get rows(): UploadRow[] {
        return this.innerRows;
    }

    set rows(value: UploadRow[]) {
        this.innerRows = value;
        this.project();
    }

    selectBucket(bucket: string): void {
        this.picked = true;
        this.selectedBucket = bucket;
        this.project();
        // Stacked on a phone, the detail sits below the list: take the user to what they asked for.
        if (!this.layout.isDesktop()) {
            setTimeout(() => this.detail?.nativeElement.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
        }
    }

    /** The header button: the upload check and the exposure check, together. Size stays a
     *  per-bucket press, because a count can take minutes and costs a LIST per thousand objects. */
    checkAll(): void {
        this.check();
        this.exposureCard?.check();
    }

    onSelect(connection: S3Connection): void {
        this.selected = connection;
        this.report = null;
        this.rows = [];
        this.failure = null;
        this.reportIsOld = false;
        this.bucketNames = [];
        this.selectedBucket = null;
        this.picked = false;
        this.storedLoaded = false;
        this.exposure = null;
        this.sizes = {};
        this.readStored();
        this.check();
    }

    check(): void {
        if (!this.selected) {
            return;
        }
        this.checking = true;
        // A new choice supersedes the running check rather than being swallowed by it:
        // unsubscribing cancels the old connection's in-flight calls, and the ownership
        // test below drops a report that arrives for anything but the current selection.
        this.checkSubscription?.unsubscribe();
        this.checkSubscription = this.maintenance.check(this.selected).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: report => {
                if (report.connectionId !== this.selected?.connectionId) {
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
                this.bucketNames = report.buckets.map(bucket => bucket.bucket);
                this.refreshRows();
            },
            error: () => this.checking = false,
        });
    }

    onMeasure(row: UploadRow): void {
        if (!this.selected) {
            return;
        }
        this.picked = true;
        this.patchRow(row, { measuring: true, measureFailed: false });
        this.maintenance.measure(this.selected, row).subscribe({
            next: parts => this.patchRow(row, { parts, measuring: false }),
            error: () => this.patchRow(row, { measuring: false, measureFailed: true }),
        });
    }

    onAbort(rows: UploadRow[]): void {
        if (!this.selected || !this.report) {
            return;
        }
        this.picked = true;
        const connection = this.selected;
        const knownBytes = rows.reduce((sum, r) => sum + (r.parts?.bytes ?? 0), 0);
        this.maintenance.abort(connection, rows, knownBytes).pipe(toArray()).subscribe(outcomes => {
            const aborted = outcomes.filter(o => o.status === 'aborted');
            const notAborted = outcomes.length - aborted.length;
            this.report = withoutUploads(this.report, aborted.map(o => o.upload));
            this.rows = applyAbortOutcomes(this.rowsOf(this.report), outcomes)
                .map(row => ({ ...row, parts: this.rows.find(r => r.uploadId === row.uploadId)?.parts }));
            void this.store.set(connection.connectionId, summarize(this.report));
            const freed = aborted.reduce((sum, o) => sum + (rows.find(r => r.uploadId === o.upload.uploadId)?.parts?.bytes ?? 0), 0);
            const first = `${aborted.length} ${aborted.length === 1 ? 'upload' : 'uploads'} aborted.`
                + (freed > 0 ? ` About ${formatBytes(freed)} freed on ${connection.connectionName}.` : '');
            if (notAborted > 0) {
                this.messages.showWarn(`${first} ${notAborted} could not be aborted; they stay in the list.`, 8000);
            } else {
                this.messages.showSuccess(first);
            }
        });
    }

    get total(): number {
        return this.rows.length;
    }

    get stale(): number {
        return this.rows.filter(r => r.stale).length;
    }

    get bucketsFailed(): number {
        return this.report?.buckets.filter(b => b.status !== 'checked').length ?? 0;
    }

    trackBucket(_: number, item: BucketItem): string {
        return item.bucket;
    }

    /** The note on what MCP agents can run here, where MCP is served. */
    get mcpShown(): boolean {
        return this.server.shown('mcp');
    }

    get isCloud(): boolean {
        return this.selected?.type === ConnectionTypeEnum.cloud;
    }

    bucketMessage(bucket: MaintenanceReport['buckets'][number]): string {
        switch (bucket.status) {
            case 'checked': return 'Checked';
            case 'access-denied': return 'Could not check: access denied. The connection\'s keys need s3:ListBucketMultipartUploads.';
            case 'unsupported': return 'This provider does not offer this check.';
            default: return `Could not check: ${bucket.message}`;
        }
    }

    failureMessage(): string {
        return this.failure?.kind === 'endpoint'
            ? 'Not available for cloud connections yet.'
            : `Could not list this connection's buckets. ${this.failure?.message ?? ''}`;
    }

    /** Re-reads what the store holds for the selected connection: the exposure reading and every
     *  bucket's size. A read for a connection the user has since left is dropped. */
    private readStored(): void {
        const connection = this.selected;
        if (!connection) {
            return;
        }
        const read = ++this.storedReads;
        void Promise.all([this.store.getExposure(connection.connectionId), this.store.allSizes(connection.connectionId),
            this.store.allHistories(connection.connectionId)])
            .then(([exposure, sizes, histories]) => {
                if (read !== this.storedReads || connection.connectionId !== this.selected?.connectionId) {
                    return;
                }
                this.exposure = exposure ?? null;
                this.sizes = sizes;
                this.histories = histories;
                this.storedLoaded = true;
                this.project();
            });
    }

    /** Rebuilds the list and the selected bucket's slice from the report, the rows and the store. */
    private project(): void {
        const outcomes = this.report?.buckets ?? [];
        const byBucket = new Map<string, UploadRow[]>();
        for (const row of this.innerRows) {
            const list = byBucket.get(row.bucket);
            if (list) {
                list.push(row);
            } else {
                byBucket.set(row.bucket, [row]);
            }
        }
        this.bucketItems = outcomes
            .map(outcome => bucketItem(outcome, byBucket.get(outcome.bucket) ?? [],
                storedVerdict(this.exposure, outcome.bucket), this.sizes[outcome.bucket], this.histories[outcome.bucket]))
            // Stable: equal ranks keep the connection's own bucket order.
            .sort((a, b) => a.rank - b.rank);
        if (!this.picked || !this.bucketItems.some(item => item.bucket === this.selectedBucket)) {
            this.selectedBucket = this.bucketItems[0]?.bucket ?? null;
            // Chosen on everything the page will know: from here on the choice stays.
            this.picked = !!this.selectedBucket && !!this.report && this.storedLoaded;
        }
        this.selectedOutcome = outcomes.find(outcome => outcome.bucket === this.selectedBucket) ?? null;
        this.selectedItem = this.bucketItems.find(item => item.bucket === this.selectedBucket);
        this.attention = this.bucketItems.filter(item => item.tone === 'bad' || item.tone === 'warn').length;
        this.publicCount = this.bucketItems.filter(item => item.exposure === 'public').length;
        // Kept when unchanged: a store-only refresh (a size reading) must not hand the uploads
        // table a new array, or it rebuilds its filter options for nothing.
        const rows = this.selectedBucket ? byBucket.get(this.selectedBucket) ?? [] : [];
        if (rows.length !== this.selectedRows.length || rows.some((row, i) => row !== this.selectedRows[i])) {
            this.selectedRows = rows;
        }
    }

    private refreshRows(): void {
        if (!this.report) {
            return;
        }
        const measured = new Map(this.rows.filter(r => r.parts).map(r => [r.uploadId, r.parts]));
        const failures = new Map(this.rows.filter(r => r.abortFailure).map(r => [r.uploadId, r.abortFailure]));
        this.rows = this.rowsOf(this.report).map(row => ({
            ...row, parts: measured.get(row.uploadId), abortFailure: failures.get(row.uploadId),
        }));
    }

    /** The report's rows, each carrying the key as the user knows it: `key` stays absolute
     *  because abort and measure send it to S3, so a scoped connection needs the second
     *  spelling for the screen. */
    private rowsOf(report: MaintenanceReport): UploadRow[] {
        const connection = this.selected;
        return toRows(report, this.inFlight).map(row => ({
            ...row,
            displayKey: connection ? toRelativeKey(scopeFor(connection, row.bucket), row.key) : row.key,
        }));
    }

    private patchRow(row: UploadRow, patch: Partial<UploadRow>): void {
        this.rows = this.rows.map(r => r.uploadId === row.uploadId && r.bucket === row.bucket ? { ...r, ...patch } : r);
    }
}
