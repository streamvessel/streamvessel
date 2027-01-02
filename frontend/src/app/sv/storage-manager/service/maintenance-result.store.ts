import { Injectable } from '@angular/core';
import { merge, Observable, Subject } from 'rxjs';
import { map } from 'rxjs/operators';
import { KeyValueStorage } from '../../../service/runtime/key-value-storage';
import { BucketSize } from './dto/bucket-size';
import { HistorySize } from './dto/history-size';
import { ExposureVerdict } from './dto/bucket-exposure';

// Key scheme for every record this store keeps: `maintenance_<kind>/<connectionId>[/<bucket>]`.
// A record is per-connection unless its kind is inherently per-bucket, in which case the bucket
// is a further path segment — the size record is per connection AND bucket, since
// `KeyValueStorage` has no atomic update: a shared per-connection record would need a
// read-modify-write, and two tabs measuring different buckets of the same connection would lose
// one bucket's reading. `remove(connectionId)` sweeps every kind for that connection.
const PREFIX = 'maintenance_';
const RESULT_PREFIX = 'maintenance_result/';
const EXPOSURE_PREFIX = 'maintenance_exposure/';
const SIZE_PREFIX = 'maintenance_size/';
const HISTORY_PREFIX = 'maintenance_versioning/';
const DISMISSED_KEY = 'maintenance_banner_dismissed';

/** One store write per key per window, so a count of twenty chunks does not cost forty
 *  whole-area reads in whatever tab is showing the Connections list. The caller forces a write
 *  on stop, on the ceiling and on completion, which is what makes the last reading the stored
 *  one. */
export const SIZE_WRITE_INTERVAL_MS = 5_000;

/** Where a connection's per-bucket records of one kind start: `maintenance_size/<connection>/`. */
function bucketPrefix(kindPrefix: string, connectionId: string): string {
    return kindPrefix + connectionId + '/';
}

function sizeKey(connectionId: string, bucket: string): string {
    return bucketPrefix(SIZE_PREFIX, connectionId) + bucket;
}

function historyKey(connectionId: string, bucket: string): string {
    return bucketPrefix(HISTORY_PREFIX, connectionId) + bucket;
}

/** Whether a change to `key` can concern this connection's record of `kind`. An unknown key
 *  (a `remove`, which sweeps every kind at once) concerns everything. */
export function touches(key: string | undefined, kind: 'result' | 'exposure' | 'size' | 'history', connectionId: string): boolean {
    if (key === undefined) {
        return true;
    }
    switch (kind) {
        case 'result': return key === RESULT_PREFIX + connectionId;
        case 'exposure': return key === EXPOSURE_PREFIX + connectionId;
        case 'size': return key.startsWith(bucketPrefix(SIZE_PREFIX, connectionId));
        case 'history': return key.startsWith(bucketPrefix(HISTORY_PREFIX, connectionId));
    }
}

/** What the Connections list shows about a connection's last check, on this device. */
export interface MaintenanceSummary {
    checkedAt: string;
    total: number;
    /** Older than STALE_UPLOAD_DAYS at checkedAt. */
    stale: number;
    bucketsChecked: number;
    bucketsFailed: number;
}

/** What the Connections list shows about a connection's last exposure check, on this device. */
export interface ExposureSummary {
    checkedAt: string;
    /** Buckets where either reading came back `public`. */
    publicBuckets: string[];
    /** Buckets that answered either way. */
    checked: number;
    /** Buckets whose reading could not be taken. */
    unknown: number;
    /** How many buckets the connection has, when the run was capped. Absent otherwise. */
    ofBuckets?: number;
    /** Each checked bucket's settled reading: `public` when either probe answered without keys,
     *  `private` when both refused, `unknown` otherwise. What the Maintenance bucket list and the
     *  bucket selector badge per bucket. Absent on records written before it existed, which is
     *  why every reader falls back to `publicBuckets` and says nothing about the rest. */
    verdicts?: Record<string, ExposureVerdict>;
}

/** A stored exposure record's reading for one bucket. Records written before `verdicts`
 *  existed can still say which buckets were public, and nothing about the rest. */
export function storedVerdict(summary: ExposureSummary | null | undefined, bucket: string): ExposureVerdict | undefined {
    if (!summary) {
        return undefined;
    }
    return summary.verdicts?.[bucket] ?? (summary.publicBuckets.includes(bucket) ? 'public' : undefined);
}

/** The counts the banner was dismissed at; it shows again when they change.
 *  A `BannerDismissal` written before `dismissedPublic` existed has no such field — read it as
 *  `dismissal.dismissedPublic ?? 0`, never compared directly, or every banner dismissed before
 *  this field shipped reappears once, unprompted, the first time anyone loads the app after it.
 */
export interface BannerDismissal {
    dismissedTotal: number;
    dismissedStale: number;
    dismissedPublic: number;
}

@Injectable({ providedIn: 'root' })
export class MaintenanceResultStore {
    private readonly ownWrites = new Subject<string | undefined>();
    private readonly lastSizeWrite = new Map<string, number>();
    /** Every write, carrying the key it changed (`undefined` for a sweep); filter with `touches`. */
    readonly keyChanges$: Observable<string | undefined>;
    readonly changes$: Observable<void>;

    constructor(private storage: KeyValueStorage) {
        // Merged, because the web adapter's stream is the `storage` event, which fires in
        // other tabs and never in the one that wrote.
        this.keyChanges$ = merge(
            this.storage.onChangedWithPrefix(PREFIX).pipe(map(change => change.key)),
            this.ownWrites,
        );
        this.changes$ = this.keyChanges$.pipe(map((): void => undefined));
    }

    get(connectionId: string): Promise<MaintenanceSummary | undefined> {
        return this.storage.get<MaintenanceSummary>(RESULT_PREFIX + connectionId);
    }

    async set(connectionId: string, summary: MaintenanceSummary): Promise<void> {
        await this.storage.set(RESULT_PREFIX + connectionId, summary);
        this.ownWrites.next(RESULT_PREFIX + connectionId);
    }

    /** Drops every maintenance record kind for this connection — the upload summary, the
     *  exposure summary and every per-bucket size and history record — so deleting a connection leaves
     *  nothing behind. The size records are swept by prefix rather than by a computed key,
     *  since this kind no longer has just one: which buckets a connection has been measured
     *  on is not known here without reading the store.
     */
    async remove(connectionId: string): Promise<void> {
        const sizeKeys = Object.keys(await this.storage.getAllWithPrefix(bucketPrefix(SIZE_PREFIX, connectionId)));
        const historyKeys = Object.keys(await this.storage.getAllWithPrefix(bucketPrefix(HISTORY_PREFIX, connectionId)));
        await Promise.all([
            this.storage.remove(RESULT_PREFIX + connectionId),
            this.storage.remove(EXPOSURE_PREFIX + connectionId),
            ...sizeKeys.map(key => this.storage.remove(key)),
            ...historyKeys.map(key => this.storage.remove(key)),
        ]);
        sizeKeys.forEach(key => this.lastSizeWrite.delete(key));
        this.ownWrites.next(undefined);
    }

    async all(): Promise<Record<string, MaintenanceSummary>> {
        const raw = await this.storage.getAllWithPrefix(RESULT_PREFIX);
        const summaries: Record<string, MaintenanceSummary> = {};
        for (const key of Object.keys(raw)) {
            summaries[key.slice(RESULT_PREFIX.length)] = raw[key] as MaintenanceSummary;
        }
        return summaries;
    }

    getExposure(connectionId: string): Promise<ExposureSummary | undefined> {
        return this.storage.get<ExposureSummary>(EXPOSURE_PREFIX + connectionId);
    }

    async setExposure(connectionId: string, summary: ExposureSummary): Promise<void> {
        await this.storage.set(EXPOSURE_PREFIX + connectionId, summary);
        this.ownWrites.next(EXPOSURE_PREFIX + connectionId);
    }

    async allExposure(): Promise<Record<string, ExposureSummary>> {
        const raw = await this.storage.getAllWithPrefix(EXPOSURE_PREFIX);
        const summaries: Record<string, ExposureSummary> = {};
        for (const key of Object.keys(raw)) {
            summaries[key.slice(EXPOSURE_PREFIX.length)] = raw[key] as ExposureSummary;
        }
        return summaries;
    }

    getSize(connectionId: string, bucket: string): Promise<BucketSize | undefined> {
        return this.storage.get<BucketSize>(sizeKey(connectionId, bucket));
    }

    /**
     * Throttled unless `force`. A skipped write is not a lost reading: the loop forces one on
     * stop, on the ceiling and on completion, so the stored record always ends the press up to
     * date. What a closed tab can lose is bounded by the window — at most the chunks counted in
     * the last five seconds, not the whole press.
     */
    async setSize(connectionId: string, bucket: string, size: BucketSize,
                  opts: { force?: boolean } = {}): Promise<void> {
        const key = sizeKey(connectionId, bucket);
        const now = Date.now();
        const last = this.lastSizeWrite.get(key);
        if (!opts.force && last !== undefined && now - last < SIZE_WRITE_INTERVAL_MS) {
            return;
        }
        this.lastSizeWrite.set(key, now);
        await this.storage.set(key, size);
        this.ownWrites.next(key);
    }

    allSizes(connectionId: string): Promise<Record<string, BucketSize>> {
        return this.byBucket<BucketSize>(bucketPrefix(SIZE_PREFIX, connectionId));
    }

    /** A bucket's history size, written after every chunk: a chunk is up to fifty pages, rarely seconds apart. */
    async setHistory(connectionId: string, bucket: string, history: HistorySize): Promise<void> {
        const key = historyKey(connectionId, bucket);
        await this.storage.set(key, history);
        this.ownWrites.next(key);
    }

    allHistories(connectionId: string): Promise<Record<string, HistorySize>> {
        return this.byBucket<HistorySize>(bucketPrefix(HISTORY_PREFIX, connectionId));
    }

    /** One bucket's history size, without reading the connection's others. */
    getHistory(connectionId: string, bucket: string): Promise<HistorySize | undefined> {
        return this.storage.get<HistorySize>(historyKey(connectionId, bucket));
    }

    /** Every record under `prefix`, by the bucket its key ends with. */
    private async byBucket<T>(prefix: string): Promise<Record<string, T>> {
        const raw = await this.storage.getAllWithPrefix(prefix);
        const records: Record<string, T> = {};
        for (const key of Object.keys(raw)) {
            records[key.slice(prefix.length)] = raw[key] as T;
        }
        return records;
    }

    getDismissal(): Promise<BannerDismissal | undefined> {
        return this.storage.get<BannerDismissal>(DISMISSED_KEY);
    }

    async dismiss(dismissal: BannerDismissal): Promise<void> {
        await this.storage.set(DISMISSED_KEY, dismissal);
        this.ownWrites.next(DISMISSED_KEY);
    }
}
