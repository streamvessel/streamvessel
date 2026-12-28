import { Component, DestroyRef, inject, Input, OnChanges, SimpleChanges, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, Subscription } from 'rxjs';
import { desktopApp } from '../../../../service/target';
import { isAwsConnection } from '../../connectors/s3/extension/exposure-probe-url';
import { messageOf, MaintenanceService } from '../../service/maintenance.service';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { S3Connection } from '../../service/dto/S3Connection';
import { BucketSize } from '../../service/dto/bucket-size';
import {
    actionLabel, DISAGREEMENT_NOTE, isOverCeiling, metricsFailureMessage, objectsLabel, sizeLabel, sourceLabel,
} from '../../common/bucket-size-wording';

interface SizeRow {
    bucket: string;
    /** The stored reading, or the running total while a count is in flight. */
    size?: BucketSize;
    counting: boolean;
    reading: boolean;
    error?: string;
}

/** The Maintenance page's size card. It learns a connection's buckets from the page's own
 *  upload check (`MaintenanceService.check()`'s report) rather than requesting its own bucket
 *  list, so it shows nothing until that check has run once for the connection — see
 *  `[buckets]` below. */
@Component({
    selector: 'app-bucket-size',
    templateUrl: './bucket-size.component.html',
    styleUrls: ['./bucket-size.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class BucketSizeComponent implements OnChanges {
    @Input() connection: S3Connection | null = null;
    /** The buckets the page's upload check found. The card lists nothing of its own. */
    @Input() buckets: string[] = [];
    /** When set, only this bucket's row is shown: the page's detail panel. Every row is still
     *  kept, so a count running for one bucket survives the user looking at another. */
    @Input() bucket: string | null = null;

    rows: SizeRow[] = [];
    /** True once the store read for the current connection has answered, so the empty state
     *  is only shown once we actually know there is nothing to show. */
    loaded = false;
    readonly actionLabel = actionLabel;
    readonly objectsLabel = objectsLabel;
    readonly sizeLabel = sizeLabel;
    readonly sourceLabel = sourceLabel;
    readonly isOverCeiling = isOverCeiling;
    readonly disagreementNote = DISAGREEMENT_NOTE;

    /** The one count allowed at a time, so a connection with forty buckets cannot be made to
     *  open forty concurrent walks by clicking down the list. */
    private running: { bucket: string; stop: Subject<void>; sub: Subscription } | null = null;
    /** What the store held for this connection, by bucket. Read once per connection and kept,
     *  because the bucket names arrive later — see `rebuildRows`. */
    private storedSizes: Record<string, BucketSize> = {};
    private readonly destroyRef = inject(DestroyRef);

    constructor(private maintenance: MaintenanceService, private store: MaintenanceResultStore) {
    }

    get counting(): boolean {
        return this.running !== null;
    }

    /** Never off an AWS endpoint, and never on desktop whatever the endpoint (see
     *  S3LocalService.readBucketMetrics). */
    get metricsOffered(): boolean {
        return !desktopApp() && !!this.connection && isAwsConnection(this.connection.serviceEndpoint);
    }

    /** The rows on screen: every bucket's, or the one `bucket` names. */
    get visibleRows(): SizeRow[] {
        return this.bucket ? this.rows.filter(row => row.bucket === this.bucket) : this.rows;
    }

    get failedRows(): SizeRow[] {
        return this.visibleRows.filter(row => !!row.error);
    }

    /** Whether the table currently shows readings from both methods at once — the condition
     *  under which the two can disagree, and the note below the table earns its place. */
    get showsBothSources(): boolean {
        const sources = this.visibleRows.map(row => row.size).filter((size): size is BucketSize => !!size).map(size => size.source);
        return sources.includes('walk') && sources.includes('metrics');
    }

    get nothingMeasured(): boolean {
        return this.visibleRows.every(row => !row.size);
    }

    ngOnChanges(changes: SimpleChanges): void {
        if ('connection' in changes) {
            this.onConnectionChange();
        } else if ('buckets' in changes) {
            this.rebuildRows();
        }
    }

    /**
     * Starts (or restarts) a count for this row. The stored reading is the seed:
     * `MaintenanceService.measureBucket` continues from it when it has a `resumeToken`
     * (Continue) and starts fresh otherwise (Re-measure, and the CloudWatch-sourced "Count
     * exactly", since a metrics reading never carries a `resumeToken`).
     */
    measure(row: SizeRow): void {
        const connection = this.connection;
        if (!connection || this.running) {
            return;
        }
        const stop = new Subject<void>();
        this.patch(row.bucket, { counting: true, error: undefined });
        // Assigned BEFORE subscribing: a synchronous source (a stubbed connector, a cached
        // reading) can run its `complete` handler from inside `subscribe` itself, and that
        // handler sets `this.running = null`. Assigning the record after `subscribe` returns
        // would then overwrite that `null` with a now-stale record, leaving `counting` — and
        // the one-count gate — stuck true for the rest of the card's life.
        const running: { bucket: string; stop: Subject<void>; sub: Subscription } = {
            bucket: row.bucket, stop, sub: new Subscription(),
        };
        this.running = running;
        running.sub = this.maintenance.measureBucket(connection, row.bucket, row.size, stop)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: size => {
                    if (connection.connectionId !== this.connection?.connectionId) {
                        return;
                    }
                    this.patch(row.bucket, { size });
                },
                // Both terminal handlers test ownership for the same reason `next` does: a count
                // the user walked away from is deliberately left running (see onConnectionChange),
                // so its completion can land after another connection's rows are on screen.
                error: error => {
                    this.running = null;
                    if (connection.connectionId !== this.connection?.connectionId) {
                        return;
                    }
                    this.patch(row.bucket, { counting: false, error: messageOf(error) });
                },
                complete: () => {
                    this.running = null;
                    if (connection.connectionId !== this.connection?.connectionId) {
                        return;
                    }
                    this.patch(row.bucket, { counting: false });
                },
            });
    }

    /** Fires the loop's own `stop` rather than unsubscribing: the chunk already in flight runs
     *  to completion and is stored, which is the whole point of a resumable count. Unsubscribing
     *  here would throw that chunk away instead. */
    stop(): void {
        this.running?.stop.next();
    }

    /** No gesture constraint applies here — reading CloudWatch asks for no permission, unlike
     *  the host grants elsewhere in this tree that must be requested from a user gesture. */
    readMetrics(row: SizeRow): void {
        const connection = this.connection;
        if (!connection) {
            return;
        }
        this.patch(row.bucket, { reading: true, error: undefined });
        this.maintenance.readMetrics(connection, row.bucket)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: size => {
                    if (connection.connectionId !== this.connection?.connectionId) {
                        return;
                    }
                    this.patch(row.bucket, { size, reading: false });
                },
                error: error => {
                    if (connection.connectionId !== this.connection?.connectionId) {
                        return;
                    }
                    this.patch(row.bucket, { reading: false, error: metricsFailureMessage(error) });
                },
                // A source that completes without emitting must still clear the spinner — `next`
                // alone leaves the row stuck in `[loading]` for ever otherwise.
                complete: () => {
                    if (connection.connectionId !== this.connection?.connectionId) {
                        return;
                    }
                    this.patch(row.bucket, { reading: false });
                },
            });
    }

    /**
     * Rebuilds the row list for the current `buckets`, KEEPING whatever each existing row already
     * holds — its reading, its `counting` flag, its error. A `[buckets]` change is a change to the
     * list of names, never a reason to throw away a count that is running, and the parent can
     * legitimately hand over an equal-but-new array.
     *
     * A new row, and a row still without a reading, take theirs from `storedSizes`. That is what
     * makes Continue reachable at all: the page sets `[connection]` and clears `[buckets]` in one
     * turn and fills the names only when its own check answers the network, so this component
     * always reads the store BEFORE it knows which buckets to show. Minting rows with no reading
     * when the names arrive would offer Measure — a count from zero — over a stored position.
     */
    private rebuildRows(): void {
        const existing = new Map(this.rows.map(row => [row.bucket, row]));
        this.rows = this.buckets.map(bucket => {
            const row = existing.get(bucket);
            if (!row) {
                return { bucket, size: this.storedSizes[bucket], counting: false, reading: false };
            }
            // A row that is counting owns its live total; one that already has a reading keeps it.
            return row.size === undefined && !row.counting
                ? { ...row, size: this.storedSizes[bucket] }
                : row;
        });
    }

    /** A different connection: drop every row and re-read the store from scratch, cancelling
     *  whatever count was running — same shape as `BucketExposureComponent.onConnectionChange`.
     *  `store.allSizes` is a Promise, so a slower read for a connection the user has since moved
     *  on from must not land on screen under the one now selected. */
    private onConnectionChange(): void {
        // Stopped, not cancelled. This feature exists because "it takes minutes, the user
        // navigates away, and the work is thrown away" — so leaving a connection asks the loop to
        // stop the way the Stop button does: the chunk already in flight finishes and is stored,
        // then the loop completes on its own. Unsubscribing here would discard up to fifty
        // thousand objects' worth of walking. `running` stays set until that completion arrives,
        // so a second count cannot start on top of the one still landing, and every handler above
        // tests ownership before touching a row.
        this.running?.stop.next();
        this.rows = [];
        this.storedSizes = {};
        this.loaded = false;
        const connection = this.connection;
        if (!connection) {
            return;
        }
        void this.store.allSizes(connection.connectionId).then(sizes => {
            if (connection.connectionId !== this.connection?.connectionId) {
                return;
            }
            // Kept, not just applied: the names usually arrive AFTER this read, and `rebuildRows`
            // is what joins the two whichever way round they land.
            this.storedSizes = sizes;
            this.rebuildRows();
            this.loaded = true;
        });
    }

    /** Applies a patch to one row by name, replacing the array so the template re-renders. */
    private patch(bucket: string, patch: Partial<SizeRow>): void {
        this.rows = this.rows.map(row => row.bucket === bucket ? { ...row, ...patch } : row);
    }
}
