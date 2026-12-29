import { Injectable } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import { concat, defer, from, Observable, of, Subscription, throwError } from 'rxjs';
import { catchError, concatMap, finalize, map, mergeMap, switchMap, tap, toArray } from 'rxjs/operators';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { ConnectionScope, scopeRoot } from '../common/connection-scope';
import { isStale } from '../common/stale-upload';
import { DynamicS3ConnectionService } from './dynamic-s3-connection.service';
import { MaintenanceResultStore, MaintenanceSummary, ExposureSummary } from './maintenance-result.store';
import { AnalyticsService } from '../../../service/analytics.service';
import { ConnectionTypeEnum, S3Connection } from './dto/S3Connection';
import { UnfinishedUpload, UnfinishedUploadParts } from './dto/unfinished-upload';
import { BucketExposure, ExposureVerdict, isPublic, unsupportedReading } from './dto/bucket-exposure';
import { addChunk, BucketMetrics, BucketSize, MAX_CHUNKS_PER_PRESS, MEASURE_CEILING_OBJECTS, seedFrom } from './dto/bucket-size';
import { answered, errorFacts } from '../common/storage-error-facts';
import { UnsupportedByConnector } from './dto/unsupported-by-connector';
import { addHistoryChunk, HistorySize, HistorySizeChunk, seedHistory } from './dto/history-size';
import { VersionCursor } from './dto/object-version';

/** Buckets checked at once. Two keeps a many-bucket connection from opening a burst of clients. */
const CHECK_CONCURRENCY = 2;

/** Buckets checked, unscoped, at save time; the Maintenance page's own "Check exposure"
 *  passes no limit and reaches every bucket. */
export const EXPOSURE_SAVE_LIMIT = 25;

/** Matches CHECK_CONCURRENCY, named separately because the two checks are unrelated features
 *  that happen to agree on a number, not one constant two call sites share. */
export const EXPOSURE_CONCURRENCY = 2;

export type BucketOutcome =
    | { bucket: string; status: 'checked'; uploads: UnfinishedUpload[] }
    | { bucket: string; status: 'access-denied' | 'unsupported' | 'failed'; message: string };

export interface MaintenanceReport {
    connectionId: string;
    checkedAt: string;
    buckets: BucketOutcome[];
    /** 'buckets': the bucket listing failed. 'endpoint': the backend has no handlers yet. */
    failure?: { kind: 'buckets' | 'endpoint'; message: string };
}

/** Every bucket a connection reaches, capped, two at a time. One emission for the whole run —
 *  same shape as MaintenanceReport, and for the same reason: a stream of bare BucketExposure
 *  readings has no channel for "the bucket listing failed" or "the backend has no handler
 *  yet", both connection-level rather than per-bucket. */
export interface ExposureReport {
    connectionId: string;
    checkedAt: string;
    buckets: BucketExposure[];
    /** 'buckets': the bucket listing failed, or the connection no longer exists.
     *  'endpoint': the backend has no handler for this yet. */
    failure?: { kind: 'buckets' | 'endpoint'; message: string };
    /** How many buckets the connection has, when an unscoped run was capped short of that
     *  count (the same condition that sets `ExposureSummary.ofBuckets`, § maintenance-result.store).
     *  Carried on the report itself — not only in the store record `checkExposure` writes —
     *  so a caller reading the single emission (the save-time toast) never has to go back to
     *  the store to ask "was this capped", which would be a caller depending on the store
     *  write having already happened before the report arrives. Absent otherwise. */
    ofBuckets?: number;
}

export type AbortStatus = 'aborted' | 'refused' | 'failed';

export interface AbortOutcome {
    upload: UnfinishedUpload;
    status: AbortStatus;
    message?: string;
}

/** The connector is absent (S3) and permission is absent (unrestricted): an owned connection.
 *  `bucketPath` is `bucket[/prefix/]`, never a bare prefix, so the scope root is the prefix
 *  half of it, and only when that path names the bucket being checked. */
export function scopeFor(connection: S3Connection, bucket: string): ConnectionScope {
    const { bucket: scopedBucket, prefix } = parseBucketPath(connection.bucketPath);
    return {
        connectionId: connection.connectionId,
        rootId: bucket,
        rootPrefix: scopedBucket === bucket && prefix ? prefix : undefined,
    };
}

function nameOf(error: unknown): string {
    return (error as { name?: string })?.name ?? '';
}

function statusOf(error: unknown): number | undefined {
    return error instanceof HttpErrorResponse ? error.status : undefined;
}

export function messageOf(error: unknown): string {
    return (error as { message?: string })?.message || 'Unknown error';
}

/** A device connection raises the SDK's error, whose only signal is its name; a cloud
 *  connection raises an HttpErrorResponse with a status. One reading for both. */
export function bucketOutcomeOf(bucket: string, error: unknown): BucketOutcome {
    const name = nameOf(error);
    const status = statusOf(error);
    if (name === 'AccessDenied' || status === 403) {
        return { bucket, status: 'access-denied', message: 'Access denied' };
    }
    if (name === 'NotImplemented' || name === 'MethodNotAllowed' || status === 501) {
        return { bucket, status: 'unsupported', message: 'Not offered by this provider' };
    }
    return { bucket, status: 'failed', message: messageOf(error) };
}

export function abortOutcomeOf(upload: UnfinishedUpload, error: unknown): AbortOutcome {
    const name = nameOf(error);
    const status = statusOf(error);
    if (name === 'NoSuchUpload' || status === 404) {
        return { upload, status: 'aborted' };
    }
    if (name === 'AccessDenied' || status === 403) {
        return { upload, status: 'refused', message: 'Access denied' };
    }
    return { upload, status: 'failed', message: messageOf(error) };
}

/** The new GET paths answer 404 on a backend that predates them; 405 is kept for safety. A 404 the
 *  provider sent is about a bucket, not this server. */
export function isEndpointMissing(error: unknown): boolean {
    const status = statusOf(error);
    return status === 405 || (status === 404 && !answered(errorFacts(error)));
}

/** A per-bucket `checkExposure` failure — `UnsupportedByConnector` from a connector that does
 *  not serve the check for this bucket, or the rarer case the contract's JSDoc also allows,
 *  the connection having vanished mid-run. Either way this bucket's own check could not even
 *  start, which reads the same as a probe this target could never have made: `unknown` /
 *  `unsupported`, not a failure that aborts the run. */
export function exposureOutcomeOf(bucket: string, _error: unknown): BucketExposure {
    return {
        bucket,
        listing: unsupportedReading.verdict,
        objects: unsupportedReading.verdict,
        listingReason: unsupportedReading.reason,
        objectsReason: unsupportedReading.reason,
        checkedAt: new Date().toISOString(),
    };
}

const VALID_EXPOSURE_VERDICTS: ExposureVerdict[] = ['public', 'private', 'unknown'];

/** `S3BackendService.checkExposure` decodes its HTTP response with no runtime validation, so
 *  an empty or malformed 200 hands back a `BucketExposure` whose `listing`/`objects` — and
 *  `bucket` itself — are not to be trusted. A reading this service does not recognise is never
 *  trusted as a verdict — it folds into `unknown`, the same treatment a blocked probe gets,
 *  before it can reach the store or the screen as `public` or `private`. `isPublic` can never
 *  be true for the result. And the reading is *for* the bucket the caller asked about, whatever
 *  came back on the wire: `bucket` is always stamped from the parameter, never trusted from the
 *  connector's answer, so `checkExposureBuckets`' `byBucket.get(bucket)` lookup, keyed the same
 *  way, can never miss and leave a hole in `report.buckets`. */
export function sanitizeExposure(bucket: string, exposure: BucketExposure): BucketExposure {
    const listingOk = VALID_EXPOSURE_VERDICTS.includes(exposure.listing);
    const objectsOk = VALID_EXPOSURE_VERDICTS.includes(exposure.objects);
    return {
        ...exposure,
        bucket,
        listing: listingOk ? exposure.listing : 'unknown',
        objects: objectsOk ? exposure.objects : 'unknown',
        // Only overridden on the invalid branch: a well-formed reading's own reason (or lack
        // of one) is otherwise untouched, so a valid `public`/`private` reading round-trips
        // through this function unchanged apart from the bucket stamp above.
        ...(listingOk ? {} : { listingReason: 'status' as const }),
        ...(objectsOk ? {} : { objectsReason: 'status' as const }),
    };
}

/** One bucket's two readings as the single answer a badge can show, by the same rule
 *  `summarizeExposure` counts with: public settles it, two refusals settle it, anything else
 *  is unknown. */
export function settledVerdict(bucket: BucketExposure): ExposureVerdict {
    if (isPublic(bucket)) {
        return 'public';
    }
    return bucket.listing === 'private' && bucket.objects === 'private' ? 'private' : 'unknown';
}

/** The Connections-list summary a successful run writes to the store. `ofBuckets` is set only
 *  when the caller capped the run short of the connection's real bucket count — read by
 *  `common/exposure-wording.ts`'s `cappedNote`, which discloses it in a trailing sentence of
 *  its own rather than as a denominator of "can be read by anyone" (§7). */
export function summarizeExposure(report: ExposureReport, ofBuckets?: number): ExposureSummary {
    // A bucket counts as checked only when the run actually settled it: either a reading came
    // back `public` — which settles it whatever the other reading did — or both readings were
    // decided. One undecided reading leaves it unknown, and this used to require BOTH to be
    // unknown. A private listing beside an objects probe that timed out was therefore counted as
    // checked, and the card then read "No public buckets — 1 buckets checked" over a bucket whose
    // objects nobody had established anything about. Public objects behind a listing that refuses
    // is precisely the case this feature probes twice to catch, so that is the wrong bucket to
    // count as settled. `settledVerdict` is that rule, and the count is read off it so the two
    // cannot drift.
    const verdicts: Record<string, ExposureVerdict> =
        Object.fromEntries(report.buckets.map(b => [b.bucket, settledVerdict(b)]));
    const unknown = Object.values(verdicts).filter(verdict => verdict === 'unknown').length;
    const summary: ExposureSummary = {
        checkedAt: report.checkedAt,
        publicBuckets: report.buckets.filter(isPublic).map(b => b.bucket),
        checked: report.buckets.length - unknown,
        unknown,
        verdicts,
    };
    return ofBuckets !== undefined ? { ...summary, ofBuckets } : summary;
}

export function uploadsOf(report: MaintenanceReport): UnfinishedUpload[] {
    return report.buckets.flatMap(b => b.status === 'checked' ? b.uploads : []);
}

export function summarize(report: MaintenanceReport, now: number = Date.now()): MaintenanceSummary {
    const uploads = uploadsOf(report);
    return {
        checkedAt: report.checkedAt,
        total: uploads.length,
        stale: uploads.filter(u => isStale(u.initiated, now)).length,
        bucketsChecked: report.buckets.filter(b => b.status === 'checked').length,
        bucketsFailed: report.buckets.filter(b => b.status !== 'checked').length,
    };
}

/** The report after some uploads were aborted: the page keeps its screen without re-checking. */
export function withoutUploads(report: MaintenanceReport, removed: UnfinishedUpload[]): MaintenanceReport {
    const gone = new Set(removed.map(u => `${u.bucket}/${u.uploadId}`));
    return {
        ...report,
        buckets: report.buckets.map(b => b.status === 'checked'
            ? { ...b, uploads: b.uploads.filter(u => !gone.has(`${u.bucket}/${u.uploadId}`)) }
            : b),
    };
}

class EndpointMissingError extends Error {
    constructor() {
        super('Not available for cloud connections yet');
        this.name = 'EndpointMissingError';
    }
}

@Injectable({ providedIn: 'root' })
export class MaintenanceService {

    constructor(private connections: DynamicS3ConnectionService,
                private storage: ConnectorRegistry,
                private store: MaintenanceResultStore,
                private analytics: AnalyticsService) {
    }

    /** One report per call. A bucket never fails the check; the two connection-level
     *  failures come back as `failure` with no buckets and write nothing to the store. */
    check(connection: S3Connection): Observable<MaintenanceReport> {
        const connectionId = connection.connectionId;
        return this.connections.getBuckets(connectionId).pipe(
            catchError(error => throwError(() => Object.assign(new Error(messageOf(error)), { name: 'BucketsError' }))),
            switchMap(buckets => this.checkBuckets(connection, buckets)),
            catchError(error => of(failedReport(connectionId, error))),
            switchMap(report => report.failure
                ? of(report)
                // The screen does not depend on the write: storage can refuse it on quota,
                // and losing the badge's summary must not lose the report the user asked for.
                : from(this.store.set(connectionId, summarize(report))).pipe(
                    catchError(error => {
                        console.warn('Maintenance: could not store the result', error);
                        return of(undefined);
                    }),
                    map(() => report),
                )),
            tap(report => {
                if (!report.failure) {
                    const summary = summarize(report);
                    this.analytics.trackMaintenanceCheck({
                        connectionKind: connection.type === ConnectionTypeEnum.cloud ? 'cloud' : 'device',
                        uploads: summary.total, stale: summary.stale,
                        bucketsChecked: summary.bucketsChecked, bucketsFailed: summary.bucketsFailed,
                    });
                }
            }),
        );
    }

    private checkBuckets(connection: S3Connection, buckets: string[]): Observable<MaintenanceReport> {
        return from(buckets).pipe(
            mergeMap(bucket => {
                const scope = scopeFor(connection, bucket);
                return this.storage.for(scope).listUnfinishedUploads(scope).pipe(
                    map(uploads => ({ bucket, status: 'checked', uploads } as BucketOutcome)),
                    // One missing endpoint is every bucket's answer: stop, do not repeat it per row.
                    catchError(error => isEndpointMissing(error)
                        ? throwError(() => new EndpointMissingError())
                        : of(bucketOutcomeOf(bucket, error))),
                );
            }, CHECK_CONCURRENCY),
            toArray(),
            map(outcomes => {
                const byBucket = new Map(outcomes.map(o => [o.bucket, o]));
                return {
                    connectionId: connection.connectionId,
                    checkedAt: new Date().toISOString(),
                    buckets: buckets.map(bucket => byBucket.get(bucket)),
                };
            }),
        );
    }

    /** One report per call. A per-bucket failure never fails the check (§ exposureOutcomeOf);
     *  the two connection-level failures come back as `failure` with no buckets and write
     *  nothing to the store. `opts.trigger` carries no default — every caller says why it is
     *  checking, because the analytics event needs it and it cannot be inferred from `limit`. */
    checkExposure(connection: S3Connection, opts: { limit?: number; trigger: 'save' | 'page' }): Observable<ExposureReport> {
        const connectionId = connection.connectionId;
        const { bucket: scopedBucket } = parseBucketPath(connection.bucketPath);
        // Set only when an unscoped run is capped short of the connection's real bucket
        // count; read back into the written summary's `ofBuckets` and the toast's total.
        let ofBuckets: number | undefined;
        return this.connections.getBuckets(connectionId).pipe(
            catchError(error => throwError(() => Object.assign(new Error(messageOf(error)), { name: 'BucketsError' }))),
            switchMap(buckets => {
                let toCheck = buckets;
                if (!scopedBucket && opts.limit !== undefined && buckets.length > opts.limit) {
                    toCheck = buckets.slice(0, opts.limit);
                    ofBuckets = buckets.length;
                }
                return this.checkExposureBuckets(connection, toCheck);
            }),
            catchError(error => of(failedExposureReport(connectionId, error))),
            // Stamped on the report itself, not only into the store write below — a caller
            // reading this single emission (the save-time toast) must not have to depend on
            // that write having already happened, which is a caller-observable ordering
            // nothing in the types enforces.
            map(report => (report.failure || ofBuckets === undefined) ? report : { ...report, ofBuckets }),
            switchMap(report => report.failure
                ? of(report)
                // The screen does not depend on the write: storage can refuse it on quota,
                // and losing the badge's summary must not lose the report the user asked for.
                : from(this.store.setExposure(connectionId, summarizeExposure(report, ofBuckets))).pipe(
                    catchError(error => {
                        console.warn('Maintenance: could not store the exposure result', error);
                        return of(undefined);
                    }),
                    map(() => report),
                )),
            tap(report => {
                if (!report.failure) {
                    const summary = summarizeExposure(report, ofBuckets);
                    this.analytics.trackExposureCheck({
                        connectionKind: connection.type === ConnectionTypeEnum.cloud ? 'cloud' : 'device',
                        buckets: report.buckets.length,
                        publicBuckets: summary.publicBuckets.length,
                        unknown: summary.unknown,
                        trigger: opts.trigger,
                    });
                }
            }),
        );
    }

    private checkExposureBuckets(connection: S3Connection, buckets: string[]): Observable<ExposureReport> {
        return from(buckets).pipe(
            mergeMap(bucket => {
                const scope = scopeFor(connection, bucket);
                return this.storage.for(scope).checkExposure(scope).pipe(
                    map(exposure => sanitizeExposure(bucket, exposure)),
                    // One missing endpoint is every bucket's answer: stop, do not repeat it per row.
                    catchError(error => isEndpointMissing(error)
                        ? throwError(() => new EndpointMissingError())
                        : of(exposureOutcomeOf(bucket, error))),
                );
            }, EXPOSURE_CONCURRENCY),
            toArray(),
            map(outcomes => {
                const byBucket = new Map(outcomes.map(o => [o.bucket, o]));
                return {
                    connectionId: connection.connectionId,
                    checkedAt: new Date().toISOString(),
                    buckets: buckets.map(bucket => byBucket.get(bucket)) as BucketExposure[],
                };
            }),
        );
    }

    /**
     * Drives chunks until the listing ends, the ceiling for this press is reached, or `stop`
     * fires. Emits the running total after every chunk; the last emission is what is stored.
     *
     * `stop` and the ceiling are evaluated BETWEEN chunks, never mid-chunk: the in-flight
     * `measureBucketChunk` always runs to completion, and its numbers are accumulated and
     * written before the loop ends. A chunk is already the unit of work — one round trip on the
     * cloud path, up to fifty on the device path — so this is the granularity the design has,
     * not a coarsening of a finer stop.
     *
     * Not wrapped in `outsideZone`: on the cloud path a chunk is one `HttpClient` call, which runs
     * in the zone the caller asks from. The
     * device path wraps itself, one level down.
     */
    measureBucket(connection: S3Connection, bucket: string,
                  stored?: BucketSize, stop?: Observable<void>): Observable<BucketSize> {
        const scope = scopeFor(connection, bucket);
        const prefix = scopeRoot(scope) || undefined;
        const connector = this.storage.for(scope);
        // Everything mutable is built inside the `defer`, per subscription: on the cloud path
        // `HostAccessService.recoverMissingGrant` re-invokes a recovered source from the
        // beginning, and an accumulator that survived that re-invocation would count the chunk
        // which triggered grant recovery twice.
        return defer(() => {
            let stopRequested = false;
            const watching = new Subscription();
            if (stop) {
                watching.add(stop.subscribe(() => stopRequested = true));
            }
            let reported: BucketSize | undefined;

            const step = (acc: BucketSize | undefined, countedThisPress: number,
                          chunksThisPress: number): Observable<BucketSize> =>
                connector.measureBucketChunk(scope, acc?.resumeToken).pipe(
                    mergeMap(chunk => {
                        const next = addChunk(acc, chunk, new Date().toISOString(), prefix);
                        // Work done is work done: a restart does not refund the objects this
                        // press already walked, so the ceiling keeps bounding the real cost.
                        const counted = countedThisPress + chunk.objects;
                        const chunks = chunksThisPress + 1;
                        // Three ways to be done, and the chunk count is not redundant: a chunk
                        // that spends its page budget on a sparse region counts almost nothing
                        // and still hands back a position, so the object ceiling alone would let
                        // a press run for ever.
                        const done = !next.resumeToken || stopRequested
                            || counted >= MEASURE_CEILING_OBJECTS || chunks >= MAX_CHUNKS_PER_PRESS;
                        const written = from(this.store.setSize(connection.connectionId, bucket, next, { force: done }))
                            .pipe(
                                catchError(error => {
                                    console.warn('Maintenance: could not store the size reading', error);
                                    return of(undefined);
                                }),
                                map(() => next),
                            );
                        return done ? written : concat(written, defer(() => step(next, counted, chunks)));
                    }),
                );

            return step(seedFrom(stored), 0, 0).pipe(
                tap(size => reported = size),
                finalize(() => {
                    watching.unsubscribe();
                    if (reported) {
                        this.analytics.trackBucketMeasure({
                            connectionKind: connection.type === ConnectionTypeEnum.cloud ? 'cloud' : 'device',
                            source: reported.source,
                            objects: reported.objects,
                            passes: reported.passes,
                            completed: !reported.resumeToken,
                        });
                    }
                }),
            );
        });
    }

    /**
     * Walks the bucket's history chunk by chunk, as `measureBucket` counts its files: until the walk
     * ends, a press has listed `MEASURE_CEILING_OBJECTS` entries, or `stop` fires between chunks.
     * Emits the running reading after every chunk and stores it, so Continue picks up where a stop,
     * a closed tab or the ceiling left it. `expiryRule` is stored with it for the "needs attention"
     * rule, which reads no lifecycle of its own.
     */
    measureHistory(connection: S3Connection, bucket: string, expiryRule: boolean,
                   stored?: HistorySize, stop?: Observable<void>): Observable<HistorySize> {
        const scope = scopeFor(connection, bucket);
        const prefix = scopeRoot(scope) || undefined;
        const connector = this.storage.for(scope);
        return defer(() => {
            if (!connector.measureHistoryChunk) {
                return throwError(() => new UnsupportedByConnector('measureHistoryChunk', scope.connector ?? 's3'));
            }
            const measure = (at: ConnectionScope, from?: VersionCursor): Observable<HistorySizeChunk> =>
                connector.measureHistoryChunk(at, from);
            let stopRequested = false;
            const watching = new Subscription();
            if (stop) {
                watching.add(stop.subscribe(() => stopRequested = true));
            }
            const step = (acc: HistorySize | undefined, listedThisPress: number, chunks: number): Observable<HistorySize> =>
                measure(scope, acc?.resumeFrom).pipe(
                    mergeMap(chunk => {
                        const next = addHistoryChunk(acc, bucket, chunk, new Date().toISOString(), expiryRule, prefix);
                        const listed = listedThisPress + chunk.entries;
                        const done = !next.resumeFrom || stopRequested
                            || listed >= MEASURE_CEILING_OBJECTS || chunks + 1 >= MAX_CHUNKS_PER_PRESS;
                        const written = from(this.store.setHistory(connection.connectionId, bucket, next)).pipe(
                            catchError(error => {
                                console.warn('Maintenance: could not store the history reading', error);
                                return of(undefined);
                            }),
                            map(() => next),
                        );
                        return done ? written : concat(written, defer(() => step(next, listed, chunks + 1)));
                    }),
                );
            return step(seedHistory(stored), 0, 0).pipe(finalize(() => watching.unsubscribe()));
        });
    }

    /** Records that the bucket's old versions now expire, so the stored history stops needing attention. */
    async noteExpiryRule(connectionId: string, bucket: string, history: HistorySize | undefined): Promise<void> {
        if (history && !history.expiryRule) {
            await this.store.setHistory(connectionId, bucket, { ...history, expiryRule: true });
        }
    }

    /**
     * The provider's own figure, stored as a complete reading with `source: 'metrics'`. Its
     * `measuredAt` is the datapoint's own timestamp, not now: what the card says about its age
     * ("up to 48 h old", "reported for 20 Sep") is only true of the reading, never of the call.
     */
    readMetrics(connection: S3Connection, bucket: string): Observable<BucketSize> {
        const scope = scopeFor(connection, bucket);
        const prefix = scopeRoot(scope) || undefined;
        return this.storage.for(scope).readBucketMetrics(scope).pipe(
            map((metrics: BucketMetrics) => ({
                bucket, bytes: metrics.bytes, objects: metrics.objects, source: 'metrics' as const,
                partial: false, passes: 1, startedAt: metrics.reportedAt, measuredAt: metrics.reportedAt, prefix,
            })),
            switchMap(size => from(this.store.setSize(connection.connectionId, bucket, size, { force: true })).pipe(
                catchError(error => {
                    console.warn('Maintenance: could not store the size reading', error);
                    return of(undefined);
                }),
                map(() => size),
            )),
            tap(size => this.analytics.trackBucketMeasure({
                connectionKind: connection.type === ConnectionTypeEnum.cloud ? 'cloud' : 'device',
                source: 'metrics', objects: size.objects, passes: 1, completed: true,
            })),
        );
    }

    measure(connection: S3Connection, upload: UnfinishedUpload): Observable<UnfinishedUploadParts> {
        const scope = scopeFor(connection, upload.bucket);
        return this.storage.for(scope).measureUnfinishedUpload(scope, upload.key, upload.uploadId);
    }

    /** One outcome per upload, in order, one at a time; the stream never errors. `knownBytes`
     *  is what the caller measured, for the batch event only. Wrapped in `defer` so each
     *  subscription gets its own `outcomes` accumulator: without it, a second subscription
     *  to the same call's observable (a retry, a re-subscribed async pipe) would find the
     *  array already full from the first run and never fire the batch event again. */
    abort(connection: S3Connection, uploads: UnfinishedUpload[], knownBytes: number): Observable<AbortOutcome> {
        return defer(() => {
            const outcomes: AbortOutcome[] = [];
            return from(uploads).pipe(
                concatMap(upload => {
                    const scope = scopeFor(connection, upload.bucket);
                    return this.storage.for(scope).abortMultipartUpload(scope, upload.key, upload.uploadId).pipe(
                        map(() => ({ upload, status: 'aborted' } as AbortOutcome)),
                        catchError(error => of(abortOutcomeOf(upload, error))),
                    );
                }),
                tap(outcome => outcomes.push(outcome)),
                finalize(() => {
                    if (outcomes.length === uploads.length && uploads.length > 0) {
                        this.analytics.trackMaintenanceAbort({
                            aborted: outcomes.filter(o => o.status === 'aborted').length,
                            refused: outcomes.filter(o => o.status === 'refused').length,
                            failed: outcomes.filter(o => o.status === 'failed').length,
                            bytes: knownBytes,
                        });
                    }
                }),
            );
        });
    }
}

/** The two report shapes share this failed-run case exactly, down to the field names — `never[]`
 *  is assignable to either `buckets` element type, so one function serves both callers. */
function failedRun(connectionId: string, error: unknown):
    { connectionId: string; checkedAt: string; buckets: never[]; failure: { kind: 'buckets' | 'endpoint'; message: string } } {
    const kind = error instanceof EndpointMissingError ? 'endpoint' : 'buckets';
    return { connectionId, checkedAt: new Date().toISOString(), buckets: [], failure: { kind, message: messageOf(error) } };
}

function failedReport(connectionId: string, error: unknown): MaintenanceReport {
    return failedRun(connectionId, error);
}

function failedExposureReport(connectionId: string, error: unknown): ExposureReport {
    return failedRun(connectionId, error);
}
