import type { MockedObject } from 'vitest';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, lastValueFrom, of, Subject, throwError, timer, toArray } from 'rxjs';
import { delay, mergeMap } from 'rxjs/operators';
import { abortOutcomeOf, bucketOutcomeOf, exposureOutcomeOf, ExposureReport, isEndpointMissing, MaintenanceReport, MaintenanceService, messageOf, sanitizeExposure, scopeFor, summarize, settledVerdict, summarizeExposure, withoutUploads, } from './maintenance.service';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { fakeConnector } from '../connectors/testing/fake-connector';
import { DynamicS3ConnectionService } from './dynamic-s3-connection.service';
import { MaintenanceResultStore } from './maintenance-result.store';
import { FakeKeyValueStorage } from '../../../service/runtime/testing/fake-key-value-storage';
import { AnalyticsService } from '../../../service/analytics.service';
import { ConnectionTypeEnum, S3Connection } from './dto/S3Connection';
import { UnfinishedUpload } from './dto/unfinished-upload';
import { BucketExposure, isPublic } from './dto/bucket-exposure';
import { UnsupportedByConnector } from './dto/unsupported-by-connector';
import { BucketMetrics, BucketSize, BucketSizeChunk, MAX_CHUNKS_PER_PRESS, MEASURE_CEILING_OBJECTS } from './dto/bucket-size';
import { spyObj } from '../../../../testing/spy-obj';
import { addHistoryChunk, HistorySizeChunk } from './dto/history-size';
import { VersionCursor } from './dto/object-version';

const NOW = Date.parse('2026-09-20T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW - days * 24 * 3600 * 1000).toISOString();
const sdkError = (name: string) => Object.assign(new Error(name), { name });
const httpError = (status: number) => new HttpErrorResponse({ status, statusText: 'x' });

const connection: S3Connection = {
    connectionId: 'c1', connectionName: 'Prod', accessKey: 'k', secretKey: 's',
    serviceEndpoint: 'https://s3.example.com', type: ConnectionTypeEnum.local,
};
const upload = (bucket: string, key: string, initiated: string): UnfinishedUpload => ({ bucket, key, uploadId: `u-${key}`, initiated });
const exposure = (bucket: string, overrides: Partial<BucketExposure> = {}): BucketExposure => ({ bucket, listing: 'private', objects: 'private', checkedAt: new Date(NOW).toISOString(), ...overrides });

describe('maintenance helpers', () => {
    it("reads only the server's own 404 as a missing endpoint, not a provider's", () => {
        expect(isEndpointMissing(httpError(404))).toBe(true);
        expect(isEndpointMissing(httpError(405))).toBe(true);
        expect(isEndpointMissing(new HttpErrorResponse({
            status: 404,
            error: { fieldErrors: [{ errorCode: 'NoSuchBucket' }], provider: { status: 404, message: 'The specified bucket does not exist' } },
        }))).toBe(false);
    });

    it('takes the scope root from the prefix half of bucketPath, and only for that bucket', () => {
        const scoped = { ...connection, bucketPath: 'media/team/' };

        expect(scopeFor(connection, 'media')).toEqual({ connectionId: 'c1', rootId: 'media', rootPrefix: undefined });
        expect(scopeFor(scoped, 'media')).toEqual({ connectionId: 'c1', rootId: 'media', rootPrefix: 'team/' });
        expect(scopeFor(scoped, 'other').rootPrefix).toBeUndefined();
        expect(scopeFor({ ...connection, bucketPath: 'media' }, 'media').rootPrefix).toBeUndefined();
    });

    it('reads a message off an error, or falls back when there is none', () => {
        expect(messageOf(new Error('boom'))).toBe('boom');
        expect(messageOf({})).toBe('Unknown error');
    });

    it('reads SDK error names and HTTP statuses into the same three outcomes', () => {
        expect(bucketOutcomeOf('b', sdkError('AccessDenied')).status).toBe('access-denied');
        expect(bucketOutcomeOf('b', httpError(403)).status).toBe('access-denied');
        expect(bucketOutcomeOf('b', sdkError('NotImplemented')).status).toBe('unsupported');
        expect(bucketOutcomeOf('b', sdkError('MethodNotAllowed')).status).toBe('unsupported');
        expect(bucketOutcomeOf('b', httpError(501)).status).toBe('unsupported');
        expect(bucketOutcomeOf('b', new Error('boom'))).toEqual({ bucket: 'b', status: 'failed', message: 'boom' });
    });

    it('reads an abort refusal the same way and lets a missing upload count as done', () => {
        const u = upload('b', 'k', daysAgo(1));
        expect(abortOutcomeOf(u, sdkError('AccessDenied'))).toEqual({ upload: u, status: 'refused', message: 'Access denied' });
        expect(abortOutcomeOf(u, httpError(403)).status).toBe('refused');
        expect(abortOutcomeOf(u, sdkError('NoSuchUpload')).status).toBe('aborted');
        expect(abortOutcomeOf(u, httpError(404)).status).toBe('aborted');
        expect(abortOutcomeOf(u, new Error('net')).status).toBe('failed');
    });

    it('summarises a report into the counts the Connections list shows', () => {
        const report: MaintenanceReport = {
            connectionId: 'c1', checkedAt: new Date(NOW).toISOString(),
            buckets: [
                { bucket: 'a', status: 'checked', uploads: [upload('a', 'old', daysAgo(8)), upload('a', 'new', daysAgo(1))] },
                { bucket: 'b', status: 'access-denied', message: 'no' },
            ],
        };

        expect(summarize(report, NOW)).toEqual({ checkedAt: report.checkedAt, total: 2, stale: 1, bucketsChecked: 1, bucketsFailed: 1 });
        expect(summarize(withoutUploads(report, [upload('a', 'old', daysAgo(8))]), NOW).stale).toBe(0);
    });

    it('folds a per-bucket exposure failure into that bucket\'s own unknown/unsupported reading', () => {
        const outcome = exposureOutcomeOf('a', new UnsupportedByConnector('checkExposure', 's3'));

        expect(outcome).toEqual(expect.objectContaining({
            bucket: 'a', listing: 'unknown', objects: 'unknown', listingReason: 'unsupported', objectsReason: 'unsupported',
        }));
        expect(isPublic(outcome)).toBe(false);
    });

    it('never trusts a reading it cannot recognise: an unrecognised verdict folds into unknown', () => {
        // What the backend's unvalidated decode of an empty or malformed 200 hands back.
        const malformed = { bucket: 'a', checkedAt: 't' } as unknown as BucketExposure;

        const sanitized = sanitizeExposure('a', malformed);

        expect(sanitized.listing).toBe('unknown');
        expect(sanitized.objects).toBe('unknown');
        expect(isPublic(sanitized)).toBe(false);
        // A well-formed reading is untouched, apart from the bucket stamp (see below).
        const good = exposure('b', { listing: 'public' });
        expect(sanitizeExposure('b', good)).toEqual(good);
    });

    it('never trusts the bucket a reading names either: it is always stamped from the one asked about', () => {
        // An answer that names a different bucket than the one this request was for still
        // belongs under the bucket asked about, not whatever came back on the wire.
        const mislabelled = exposure('other', { listing: 'public' });
        expect(sanitizeExposure('asked', mislabelled).bucket).toBe('asked');

        // The malformed-200 case the carry-forward exists for: no bucket in the body at all.
        const empty = {} as unknown as BucketExposure;
        const sanitized = sanitizeExposure('asked', empty);
        expect(sanitized).toEqual(expect.objectContaining({ bucket: 'asked', listing: 'unknown', objects: 'unknown' }));
        expect(isPublic(sanitized)).toBe(false);
    });

    it('settles each bucket\'s two readings into the one verdict a badge shows', () => {
        expect(settledVerdict(exposure('a', { listing: 'public', objects: 'unknown' }))).toBe('public');
        expect(settledVerdict(exposure('b', { listing: 'private', objects: 'private' }))).toBe('private');
        expect(settledVerdict(exposure('c', { listing: 'private', objects: 'unknown', objectsReason: 'timeout' }))).toBe('unknown');
    });

    it('summarises an exposure report into the counts the Connections list shows', () => {
        const report: ExposureReport = {
            connectionId: 'c1', checkedAt: new Date(NOW).toISOString(),
            buckets: [
                exposure('a', { listing: 'public' }),
                exposure('b', { listing: 'unknown', objects: 'unknown', listingReason: 'blocked', objectsReason: 'blocked' }),
            ],
        };

        expect(summarizeExposure(report)).toEqual({
            checkedAt: report.checkedAt, publicBuckets: ['a'], checked: 1, unknown: 1,
            verdicts: { a: 'public', b: 'unknown' },
        });
        expect(summarizeExposure(report, 5)).toEqual(expect.objectContaining({ ofBuckets: 5 }));
    });

    // A bucket is settled only when a reading came back `public` — which settles it whatever
    // the other reading did — or both readings were decided. This used to require BOTH readings
    // to be `unknown`, so one undecided reading beside a decided one counted as checked; the
    // first two cases below are that defect. `checked` and `unknown` are asserted
    // together on each, since the bug was that the two split wrongly, not that either was wrong
    // in isolation.
    describe('summarizeExposure: which readings settle a bucket', () => {
        const reportOf = (buckets: BucketExposure[]): ExposureReport => ({ connectionId: 'c1', checkedAt: new Date(NOW).toISOString(), buckets });

        it('a private listing beside unknown objects is unknown, not checked (the defect)', () => {
            const report = reportOf([exposure('a', { listing: 'private', objects: 'unknown' })]);

            expect(summarizeExposure(report)).toEqual(expect.objectContaining({ checked: 0, unknown: 1 }));
        });

        it('unknown listing beside private objects is unknown, not checked (the defect)', () => {
            const report = reportOf([exposure('a', { listing: 'unknown', objects: 'private' })]);

            expect(summarizeExposure(report)).toEqual(expect.objectContaining({ checked: 0, unknown: 1 }));
        });

        it('a public listing settles the bucket even with unknown objects: public and checked, never unknown', () => {
            const report = reportOf([exposure('a', { listing: 'public', objects: 'unknown' })]);

            const summary = summarizeExposure(report);

            expect(summary.publicBuckets).toEqual(['a']);
            expect(summary).toEqual(expect.objectContaining({ checked: 1, unknown: 0 }));
        });

        it('both readings decided, neither public, is checked', () => {
            const report = reportOf([exposure('a', { listing: 'private', objects: 'private' })]);

            expect(summarizeExposure(report)).toEqual(expect.objectContaining({ checked: 1, unknown: 0 }));
        });

        it('both readings unknown is still unknown — the case that already worked, kept green', () => {
            const report = reportOf([exposure('a', { listing: 'unknown', objects: 'unknown' })]);

            expect(summarizeExposure(report)).toEqual(expect.objectContaining({ checked: 0, unknown: 1 }));
        });
    });
});

describe('MaintenanceService', () => {
    let service: MaintenanceService;
    let connector: ReturnType<typeof fakeConnector>;
    let connections: MockedObject<DynamicS3ConnectionService>;
    let analytics: MockedObject<AnalyticsService>;
    let store: MaintenanceResultStore;

    beforeEach(() => {
        connector = fakeConnector();
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getBuckets']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', [
            'trackMaintenanceCheck', 'trackMaintenanceAbort', 'trackExposureCheck', 'trackBucketMeasure'
        ]);
        store = new MaintenanceResultStore(new FakeKeyValueStorage());
        TestBed.configureTestingModule({
            providers: [
                MaintenanceService,
                { provide: ConnectorRegistry, useValue: { for: () => connector } },
                { provide: DynamicS3ConnectionService, useValue: connections },
                { provide: MaintenanceResultStore, useValue: store },
                { provide: AnalyticsService, useValue: analytics },
            ],
        });
        service = TestBed.inject(MaintenanceService);
    });

    describe('check', () => {
        it('checks every bucket, keeps the bucket order, and never fails on one bucket', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c']));
            connector.listUnfinishedUploads.mockImplementation(scope => scope.rootId === 'b'
                ? throwError(() => sdkError('AccessDenied'))
                : of([upload(scope.rootId, 'k', daysAgo(9))]).pipe(delay(scope.rootId === 'a' ? 5 : 0)));

            const report = await firstValueFrom(service.check(connection));

            expect(report.failure).toBeUndefined();
            expect(report.buckets.map(b => b.bucket)).toEqual(['a', 'b', 'c']);
            expect(report.buckets.map(b => b.status)).toEqual(['checked', 'access-denied', 'checked']);
            expect(await store.get('c1')).toEqual(expect.objectContaining({ total: 2, stale: 2, bucketsChecked: 2, bucketsFailed: 1 }));
            expect(analytics.trackMaintenanceCheck).toHaveBeenCalledWith({ connectionKind: 'device', uploads: 2, stale: 2, bucketsChecked: 2, bucketsFailed: 1 });
        });

        it('runs at most two buckets at a time', async () => {
            let running = 0;
            let peak = 0;
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c', 'd']));
            connector.listUnfinishedUploads.mockImplementation(() => {
                peak = Math.max(peak, ++running);
                return of([]).pipe(delay(1), (source: any) => new (source.constructor)((subscriber: any) => {
                    const sub = source.subscribe(subscriber);
                    return () => { running--; sub.unsubscribe(); };
                }));
            });

            await firstValueFrom(service.check(connection));

            expect(peak).toBe(2);
        });

        it('reports a bucket listing failure at the connection level and writes nothing', async () => {
            connections.getBuckets.mockReturnValue(throwError(() => new Error('nope')));

            const report = await firstValueFrom(service.check(connection));

            expect(report.failure).toEqual({ kind: 'buckets', message: 'nope' });
            expect(report.buckets).toEqual([]);
            expect(await store.get('c1')).toBeUndefined();
            expect(analytics.trackMaintenanceCheck).not.toHaveBeenCalled();
        });

        it('still delivers the report when the store refuses the write', async () => {
            connections.getBuckets.mockReturnValue(of(['a']));
            connector.listUnfinishedUploads.mockReturnValue(of([upload('a', 'k', daysAgo(9))]));
            vi.spyOn(store, 'set').mockReturnValue(Promise.reject(new Error('quota')));
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            const report = await firstValueFrom(service.check(connection));

            expect(report.failure).toBeUndefined();
            expect(report.buckets.map(b => b.status)).toEqual(['checked']);
            expect(console.warn).toHaveBeenCalled();
        });

        it('stops at the first bucket when the backend has no endpoint yet', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c']));
            // A transport never errors synchronously, so neither does this mock.
            connector.listUnfinishedUploads.mockReturnValue(timer(0).pipe(mergeMap(() => throwError(() => httpError(404)))));

            const report = await firstValueFrom(service.check({ ...connection, type: ConnectionTypeEnum.cloud }));

            expect(report.failure?.kind).toBe('endpoint');
            expect(connector.listUnfinishedUploads).toHaveBeenCalledTimes(2);
        });
    });

    describe('checkExposure', () => {
        it('checks the one bucket of a scoped connection, even when a limit is given', async () => {
            const scoped = { ...connection, bucketPath: 'media/team/' };
            connections.getBuckets.mockReturnValue(of(['media']));
            connector.checkExposure.mockReturnValue(of(exposure('media')));

            const report = await firstValueFrom(service.checkExposure(scoped, { limit: 1, trigger: 'page' }));

            expect(report.failure).toBeUndefined();
            expect(report.buckets.map(b => b.bucket)).toEqual(['media']);
            expect(connector.checkExposure).toHaveBeenCalledTimes(1);
            expect(report.ofBuckets).toBeUndefined();
            expect((await store.getExposure('c1'))?.ofBuckets).toBeUndefined();
        });

        it('checks every bucket of an unscoped connection when no limit is given', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c']));
            connector.checkExposure.mockImplementation(scope => of(exposure(scope.rootId)));

            const report = await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(report.buckets.map(b => b.bucket)).toEqual(['a', 'b', 'c']);
            expect(report.ofBuckets).toBeUndefined();
            expect((await store.getExposure('c1'))?.ofBuckets).toBeUndefined();
        });

        // The save-time toast reads this field straight off the emission (§ ExposureReport) —
        // never a second read of the store record this same call writes — so it must be on the
        // report itself, not only folded into what gets persisted below.
        it('caps an unscoped connection at the limit and stamps ofBuckets onto the report, not only the store', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c', 'd']));
            connector.checkExposure.mockImplementation(scope => of(exposure(scope.rootId)));

            const report = await firstValueFrom(service.checkExposure(connection, { limit: 2, trigger: 'save' }));

            expect(report.buckets.map(b => b.bucket)).toEqual(['a', 'b']);
            expect(connector.checkExposure).toHaveBeenCalledTimes(2);
            expect(report.ofBuckets).toBe(4);
            expect((await store.getExposure('c1'))?.ofBuckets).toBe(4);
        });

        it('runs at most two buckets at a time', async () => {
            let running = 0;
            let peak = 0;
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c', 'd']));
            connector.checkExposure.mockImplementation((scope) => {
                peak = Math.max(peak, ++running);
                return of(exposure(scope.rootId)).pipe(delay(1), (source: any) => new (source.constructor)((subscriber: any) => {
                    const sub = source.subscribe(subscriber);
                    return () => { running--; sub.unsubscribe(); };
                }));
            });

            await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(peak).toBe(2);
        });

        // Finding 4 (round 3): the store write sits inside this method's own pipe (`switchMap`
        // after the report is built), not in a caller's `next:` handler — a caller cancelling
        // its subscription (S3ConnectionsComponent.onDelete, on a mocked `checkExposure` in that
        // component's own spec) proves nothing about this write unless the write itself is shown
        // to be reachable through the same cancellable chain. Real `delay` (not `fakeAsync`), so
        // the per-bucket probe is still in flight — and the store write has not been reached —
        // at the moment `unsubscribe()` runs.
        it('never reaches the store write when the subscription is cancelled before the run resolves', fakeAsync(() => {
            connections.getBuckets.mockReturnValue(of(['a']));
            connector.checkExposure.mockReturnValue(of(exposure('a')).pipe(delay(5)));
            vi.spyOn(store, 'setExposure').mockImplementation(() => undefined);

            const subscription = service.checkExposure(connection, { trigger: 'page' }).subscribe();
            subscription.unsubscribe();
            // Lets the cancelled probe's delayed timer elapse under fakeAsync's virtual clock —
            // if unsubscribing had not actually torn the chain down (e.g. a future refactor
            // makes the per-bucket probe "hot", sharing it across subscribers regardless of
            // this one leaving), the write would still land somewhere in this window.
            tick(10);

            expect(store.setExposure).not.toHaveBeenCalled();
        }));

        it('turns a per-bucket UnsupportedByConnector into that bucket\'s own reading and keeps going', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b']));
            connector.checkExposure.mockImplementation(scope => scope.rootId === 'a'
                ? throwError(() => new UnsupportedByConnector('checkExposure', 's3'))
                : of(exposure('b', { listing: 'public' })));

            const report = await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(report.failure).toBeUndefined();
            expect(report.buckets[0]).toEqual(expect.objectContaining({ bucket: 'a', listing: 'unknown', objects: 'unknown', listingReason: 'unsupported', objectsReason: 'unsupported' }));
            expect(report.buckets[1].listing).toBe('public');
        });

        it('reports a bucket listing failure at the connection level and writes nothing', async () => {
            connections.getBuckets.mockReturnValue(throwError(() => new Error('nope')));

            const report = await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(report.failure).toEqual({ kind: 'buckets', message: 'nope' });
            expect(report.buckets).toEqual([]);
            expect(await store.getExposure('c1')).toBeUndefined();
            expect(analytics.trackExposureCheck).not.toHaveBeenCalled();
        });

        it('stops at the first bucket when the backend has no endpoint yet', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c']));
            // A transport never errors synchronously, so neither does this mock.
            connector.checkExposure.mockReturnValue(timer(0).pipe(mergeMap(() => throwError(() => httpError(404)))));

            const report = await firstValueFrom(service.checkExposure({ ...connection, type: ConnectionTypeEnum.cloud }, { trigger: 'page' }));

            expect(report.failure?.kind).toBe('endpoint');
            expect(connector.checkExposure).toHaveBeenCalledTimes(2);
            expect(await store.getExposure('c1')).toBeUndefined();
        });

        it('emits exactly once for a whole run', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b']));
            connector.checkExposure.mockImplementation(scope => of(exposure(scope.rootId)));

            const reports = await lastValueFrom(service.checkExposure(connection, { trigger: 'page' }).pipe(toArray()));

            expect(reports.length).toBe(1);
        });

        it('still delivers the report when the store refuses the write', async () => {
            connections.getBuckets.mockReturnValue(of(['a']));
            connector.checkExposure.mockReturnValue(of(exposure('a')));
            vi.spyOn(store, 'setExposure').mockReturnValue(Promise.reject(new Error('quota')));
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            const report = await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(report.failure).toBeUndefined();
            expect(report.buckets.map(b => b.bucket)).toEqual(['a']);
            expect(console.warn).toHaveBeenCalled();
        });

        it('writes a summary to the store that matches the readings', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b']));
            connector.checkExposure.mockImplementation(scope => scope.rootId === 'a'
                ? of(exposure('a', { listing: 'public' }))
                : of(exposure('b', { listing: 'unknown', objects: 'unknown', listingReason: 'timeout', objectsReason: 'timeout' })));

            await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(await store.getExposure('c1')).toEqual(expect.objectContaining({ publicBuckets: ['a'], checked: 1, unknown: 1 }));
        });

        it('passes the trigger straight through to analytics, unchanged, for save and for page', async () => {
            connections.getBuckets.mockReturnValue(of(['a']));
            connector.checkExposure.mockReturnValue(of(exposure('a', { listing: 'public' })));

            await firstValueFrom(service.checkExposure(connection, { trigger: 'save' }));
            expect(analytics.trackExposureCheck).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'save' }));

            await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));
            expect(analytics.trackExposureCheck).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'page' }));
        });

        it('never trusts a malformed connector reading as a verdict: it folds into unknown and never reaches the store as public', async () => {
            connections.getBuckets.mockReturnValue(of(['a']));
            // What an unvalidated malformed 200 from the backend decodes to.
            connector.checkExposure.mockReturnValue(of({ bucket: 'a', checkedAt: new Date(NOW).toISOString() } as unknown as BucketExposure));

            const report = await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(report.buckets[0].listing).toBe('unknown');
            expect(report.buckets[0].objects).toBe('unknown');
            expect(await store.getExposure('c1')).toEqual(expect.objectContaining({ publicBuckets: [] }));
        });

        it('never leaves a hole in report.buckets: a reading with no bucket of its own still lands under the one asked about', async () => {
            connections.getBuckets.mockReturnValue(of(['a', 'b', 'c']));
            connector.checkExposure.mockImplementation(scope => scope.rootId === 'b'
                // The empty-body malformed-200 case: `outcomes.find(o => o.bucket === bucket)`
                // would miss this row entirely if `bucket` were trusted from the wire.
                ? of({} as unknown as BucketExposure)
                : of(exposure(scope.rootId)));

            const report = await firstValueFrom(service.checkExposure(connection, { trigger: 'page' }));

            expect(report.buckets.length).toBe(3);
            expect(report.buckets.every(Boolean)).toBe(true);
            expect(report.buckets.map(b => b.bucket)).toEqual(['a', 'b', 'c']);
            expect(report.buckets[1]).toEqual(expect.objectContaining({ bucket: 'b', listing: 'unknown', objects: 'unknown' }));
        });
    });

    it('measures through the connector', async () => {
        connector.measureUnfinishedUpload.mockReturnValue(of({ partCount: 1, bytes: 5 }));

        expect(await firstValueFrom(service.measure(connection, upload('a', 'k', daysAgo(1))))).toEqual({ partCount: 1, bytes: 5 });
        expect(connector.measureUnfinishedUpload).toHaveBeenCalledWith(scopeFor(connection, 'a'), 'k', 'u-k');
    });

    describe('abort', () => {
        it('aborts one at a time, reports each, never errors, and tracks the batch once', async () => {
            const uploads = [upload('a', 'x', daysAgo(8)), upload('a', 'y', daysAgo(8)), upload('b', 'z', daysAgo(8))];
            connector.abortMultipartUpload.mockImplementation((_scope, key) => key === 'y'
                ? throwError(() => sdkError('AccessDenied')) : of(undefined));

            const outcomes = await lastValueFrom(service.abort(connection, uploads, 4096).pipe(toArray()));

            expect(outcomes.map(o => o.status)).toEqual(['aborted', 'refused', 'aborted']);
            expect(vi.mocked(connector.abortMultipartUpload).mock.calls[2][0]).toEqual(scopeFor(connection, 'b'));
            expect(analytics.trackMaintenanceAbort).toHaveBeenCalledTimes(1);
            expect(analytics.trackMaintenanceAbort).toHaveBeenCalledWith({ aborted: 2, refused: 1, failed: 0, bytes: 4096 });
        });

        it('fires the batch event once per subscription', async () => {
            connector.abortMultipartUpload.mockReturnValue(of(undefined));
            const uploads = [upload('a', 'x', daysAgo(8))];

            const abort$ = service.abort(connection, uploads, 0);
            await lastValueFrom(abort$.pipe(toArray()));
            await lastValueFrom(abort$.pipe(toArray()));

            expect(analytics.trackMaintenanceAbort).toHaveBeenCalledTimes(2);
            expect(connector.abortMultipartUpload).toHaveBeenCalledTimes(2);
        });
    });

    describe('measureHistory', () => {
        const historyChunk = (overrides: Partial<HistorySizeChunk> = {}): HistorySizeChunk => ({
            noncurrentBytes: 100, noncurrentVersions: 2, deleteMarkers: 1, entries: 5, ...overrides,
        });

        it('adds the chunks up, stores each one and clears the position at the end', async () => {
            vi.spyOn(store, 'setHistory');
            const starts: (VersionCursor | undefined)[] = [];
            connector.measureHistoryChunk.mockImplementation((_scope, start) => {
                starts.push(start);
                return start === undefined
                    ? of(historyChunk({ noncurrentBytes: 1000, next: { keyMarker: 'k', versionIdMarker: 'v' } }))
                    : of(historyChunk({ noncurrentBytes: 24 }));
            });

            const readings = await lastValueFrom(service.measureHistory(connection, 'b', false).pipe(toArray()));

            expect(starts).toEqual([undefined, { keyMarker: 'k', versionIdMarker: 'v' }]);
            expect(readings[0]).toEqual(expect.objectContaining({ noncurrentBytes: 1000, partial: true }));
            expect(readings[1]).toEqual(expect.objectContaining({
                noncurrentBytes: 1024, noncurrentVersions: 4, deleteMarkers: 2, partial: false, expiryRule: false,
            }));
            expect(readings[1].resumeFrom).toBeUndefined();
            expect(store.setHistory).toHaveBeenCalledTimes(2);
            expect((await store.allHistories('c1'))['b']).toEqual(readings[1]);
        });

        it('continues a stored partial reading from its position', async () => {
            const stored = addHistoryChunk(undefined, 'b', historyChunk({ noncurrentBytes: 50, next: { keyMarker: 'k', versionIdMarker: 'v' } }),
                daysAgo(1), false);
            connector.measureHistoryChunk.mockReturnValue(of(historyChunk({ noncurrentBytes: 50 })));

            const reading = await lastValueFrom(service.measureHistory(connection, 'b', true, stored));

            expect(connector.measureHistoryChunk).toHaveBeenCalledWith(expect.anything(), { keyMarker: 'k', versionIdMarker: 'v' });
            expect(reading.noncurrentBytes).toBe(100);
            expect(reading.passes).toBe(2);
            expect(reading.startedAt).toBe(stored.startedAt);
            expect(reading.expiryRule).toBe(true);
        });

        it('pauses at the ceiling with the position kept', async () => {
            connector.measureHistoryChunk.mockReturnValue(of(historyChunk({
                entries: MEASURE_CEILING_OBJECTS, next: { keyMarker: 'k', versionIdMarker: 'v' },
            })));

            const reading = await lastValueFrom(service.measureHistory(connection, 'b', false));

            expect(connector.measureHistoryChunk).toHaveBeenCalledTimes(1);
            expect(reading.partial).toBe(true);
            expect(reading.resumeFrom).toEqual({ keyMarker: 'k', versionIdMarker: 'v' });
        });

        it('stops between chunks: the chunk in flight still counts', async () => {
            const inFlight = new Subject<HistorySizeChunk>();
            connector.measureHistoryChunk.mockReturnValue(inFlight);
            const stop$ = new Subject<void>();

            const result = lastValueFrom(service.measureHistory(connection, 'b', false, undefined, stop$));
            stop$.next();
            inFlight.next(historyChunk({ noncurrentBytes: 7, next: { keyMarker: 'k', versionIdMarker: 'v' } }));
            inFlight.complete();
            const reading = await result;

            expect(reading.noncurrentBytes).toBe(7);
            expect(reading.partial).toBe(true);
            expect(connector.measureHistoryChunk).toHaveBeenCalledTimes(1);
        });

        it('says the connector cannot when it has no history walk', async () => {
            const withoutWalk = fakeConnector();
            delete (withoutWalk as Partial<typeof withoutWalk>).measureHistoryChunk;
            connector = withoutWalk;

            await expect(lastValueFrom(service.measureHistory(connection, 'b', false))).rejects.toBeInstanceOf(UnsupportedByConnector);
        });

        it('marks a stored reading as expiring once the rule is added', async () => {
            const stored = addHistoryChunk(undefined, 'b', historyChunk(), daysAgo(1), false);
            await store.setHistory('c1', 'b', stored);

            await service.noteExpiryRule('c1', 'b', stored);

            expect((await store.allHistories('c1'))['b']?.expiryRule).toBe(true);
        });
    });

    describe('measureBucket', () => {
        const bucketChunk = (overrides: Partial<BucketSizeChunk> = {}): BucketSizeChunk => ({ bucket: 'b', bytes: 100, objects: 10, ...overrides });
        const storedSize = (overrides: Partial<BucketSize> = {}): BucketSize => ({
            bucket: 'b', bytes: 5000, objects: 500, source: 'walk', resumeToken: 'stale',
            partial: true, passes: 3, startedAt: daysAgo(2), measuredAt: daysAgo(2), ...overrides,
        });

        it('accumulates across chunks and clears the position when the listing ends', async () => {
            const resumeFroms: (string | undefined)[] = [];
            connector.measureBucketChunk.mockImplementation((_scope, resumeFrom) => {
                resumeFroms.push(resumeFrom);
                return resumeFrom === undefined
                    ? of(bucketChunk({ bytes: 1000, objects: 100, nextToken: 't1' }))
                    : of(bucketChunk({ bytes: 500, objects: 50, nextToken: undefined }));
            });

            const emissions = await lastValueFrom(service.measureBucket(connection, 'b').pipe(toArray()));

            expect(resumeFroms).toEqual([undefined, 't1']);
            expect(emissions.length).toBe(2);
            expect(emissions[0]).toEqual(expect.objectContaining({ bytes: 1000, objects: 100, resumeToken: 't1', partial: true }));
            expect(emissions[1]).toEqual(expect.objectContaining({ bytes: 1500, objects: 150, resumeToken: undefined, partial: false }));
        });

        it('passes the stored position to the first chunk and counts one more pass', async () => {
            const stored = storedSize({ passes: 2 });
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 200, objects: 20, nextToken: undefined })));

            const size = await lastValueFrom(service.measureBucket(connection, 'b', stored));

            expect(connector.measureBucketChunk).toHaveBeenCalledWith(expect.anything(), 'stale');
            expect(size.bytes).toBe(5200);
            expect(size.objects).toBe(520);
            expect(size.passes).toBe(3);
            expect(size.resumeToken).toBeUndefined();
            expect(size.startedAt).toBe(stored.startedAt);
        });

        it('starts fresh from a complete stored reading rather than continuing it', async () => {
            const stored = storedSize({ resumeToken: undefined, partial: false, passes: 4 });
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 10, objects: 1, nextToken: undefined })));

            const size = await lastValueFrom(service.measureBucket(connection, 'b', stored));

            expect(connector.measureBucketChunk).toHaveBeenCalledWith(expect.anything(), undefined);
            expect(size.bytes).toBe(10);
            expect(size.objects).toBe(1);
            expect(size.passes).toBe(1);
        });

        it('pauses at the ceiling with the position kept and partial set', async () => {
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 1, objects: MEASURE_CEILING_OBJECTS, nextToken: 'more' })));

            const size = await lastValueFrom(service.measureBucket(connection, 'b'));

            expect(size.partial).toBe(true);
            expect(size.resumeToken).toBe('more');
            expect(size.objects).toBe(MEASURE_CEILING_OBJECTS);
            expect(connector.measureBucketChunk).toHaveBeenCalledTimes(1);
        });

        it('pauses after MAX_CHUNKS_PER_PRESS chunks even when they counted almost nothing', async () => {
            let calls = 0;
            connector.measureBucketChunk.mockImplementation(() => {
                calls++;
                return of(bucketChunk({ bytes: 1, objects: 1, nextToken: `t${calls}` }));
            });

            const size = await lastValueFrom(service.measureBucket(connection, 'b'));

            expect(connector.measureBucketChunk).toHaveBeenCalledTimes(MAX_CHUNKS_PER_PRESS);
            expect(size.objects).toBe(MAX_CHUNKS_PER_PRESS);
            expect(size.partial).toBe(true);
            expect(size.resumeToken).toBe(`t${MAX_CHUNKS_PER_PRESS}`);
        });

        it('stops between chunks, never mid-chunk: the in-flight chunk is accumulated and stored first', async () => {
            vi.spyOn(store, 'setSize');
            const inFlight = new Subject<BucketSizeChunk>();
            connector.measureBucketChunk.mockReturnValue(inFlight);
            const stop$ = new Subject<void>();

            const result = lastValueFrom(service.measureBucket(connection, 'b', undefined, stop$));
            // Stop fires while the chunk is still in flight...
            stop$.next();
            // ...and only afterwards does the in-flight chunk answer.
            inFlight.next(bucketChunk({ bytes: 500, objects: 50, nextToken: 'more' }));
            inFlight.complete();
            const size = await result;

            expect(size.objects).toBe(50);
            expect(size.bytes).toBe(500);
            expect(store.setSize).toHaveBeenCalledTimes(1);
            expect(store.setSize).toHaveBeenCalledWith('c1', 'b', expect.objectContaining({ objects: 50 }), { force: true });
            expect(connector.measureBucketChunk).toHaveBeenCalledTimes(1);
        });

        it('leaves the same state on Stop as the ceiling does', async () => {
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 1, objects: MEASURE_CEILING_OBJECTS, nextToken: 'more' })));
            const atCeiling = await lastValueFrom(service.measureBucket(connection, 'b'));

            // A FRESH chunk per call, and a different one after the first, so a loop that ignored
            // `stop` would visibly add a second chunk's numbers rather than coincidentally
            // producing the same shape. Returning one already-completed Subject twice does not
            // distinguish the two: its second subscription completes with no emission, leaving the
            // last value untouched — which is how an earlier version of this test passed while
            // the stop latch was removed.
            const inFlight = new Subject<BucketSizeChunk>();
            let calls = 0;
            connector.measureBucketChunk.mockImplementation(() => {
                calls++;
                return calls === 1 ? inFlight : of(bucketChunk({ bytes: 9000, objects: 900, nextToken: 'yet-more' }));
            });
            const stop$ = new Subject<void>();
            const stopped = lastValueFrom(service.measureBucket(connection, 'b', undefined, stop$));
            stop$.next();
            inFlight.next(bucketChunk({ bytes: 1, objects: 500, nextToken: 'more' }));
            inFlight.complete();
            const atStop = await stopped;

            expect(atCeiling.partial).toBe(true);
            expect(atStop.partial).toBe(true);
            expect(atCeiling.resumeToken).toBeDefined();
            expect(atStop.resumeToken).toBe('more');
            // The second chunk was never asked for, so its numbers are nowhere in the total.
            expect(atStop.objects).toBe(500);
            expect(calls).toBe(1);
        });

        it('drops the accumulator and resets passes on a restarted chunk', async () => {
            const stored = storedSize({ bytes: 5000, objects: 500, passes: 3 });
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 10, objects: 1, nextToken: undefined, restarted: true })));

            const size = await lastValueFrom(service.measureBucket(connection, 'b', stored));

            expect(size.bytes).toBe(10);
            expect(size.objects).toBe(1);
            expect(size.passes).toBe(1);
        });

        it('never restarts on a 5xx: the error surfaces and no write happens', async () => {
            vi.spyOn(store, 'setSize').mockImplementation(() => undefined);
            connector.measureBucketChunk.mockReturnValue(throwError(() => httpError(500)));

            await expect(firstValueFrom(service.measureBucket(connection, 'b'))).rejects.toThrow();

            expect(store.setSize).not.toHaveBeenCalled();
        });

        it('writes every chunk through the store, forcing the write on stop, ceiling and completion', async () => {
            const setSize = vi.spyOn(store, 'setSize');

            // Three chunks, the last of which ends the listing: every one is written, only the
            // last forced.
            let calls = 0;
            connector.measureBucketChunk.mockImplementation(() => {
                calls++;
                return of(bucketChunk({ bytes: 1, objects: 1, nextToken: calls < 3 ? `t${calls}` : undefined }));
            });
            await lastValueFrom(service.measureBucket(connection, 'b'));
            expect(vi.mocked(setSize).mock.calls.map(args => args[3]))
                .toEqual([{ force: false }, { force: false }, { force: true }]);

            setSize.mockClear();
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 1, objects: MEASURE_CEILING_OBJECTS, nextToken: 'more' })));
            await lastValueFrom(service.measureBucket(connection, 'b'));
            expect(setSize).toHaveBeenCalledWith('c1', 'b', expect.anything(), { force: true });

            setSize.mockClear();
            const inFlight = new Subject<BucketSizeChunk>();
            connector.measureBucketChunk.mockReturnValue(inFlight);
            const stop$ = new Subject<void>();
            const stopped = lastValueFrom(service.measureBucket(connection, 'b', undefined, stop$));
            stop$.next();
            inFlight.next(bucketChunk({ bytes: 1, objects: 1, nextToken: 'more' }));
            inFlight.complete();
            await stopped;
            expect(setSize).toHaveBeenCalledWith('c1', 'b', expect.anything(), { force: true });
        });

        it('keeps counting when a store write fails', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            let calls = 0;
            connector.measureBucketChunk.mockImplementation(() => {
                calls++;
                return of(bucketChunk({ bytes: 100, objects: 100, nextToken: calls < 2 ? 't1' : undefined }));
            });
            vi.spyOn(store, 'setSize').mockReturnValue(Promise.reject(new Error('quota')));

            const size = await lastValueFrom(service.measureBucket(connection, 'b'));

            expect(size.objects).toBe(200);
            expect(connector.measureBucketChunk).toHaveBeenCalledTimes(2);
            expect(console.warn).toHaveBeenCalled();
        });

        it('gives each subscription its own accumulator', async () => {
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 100, objects: 10, nextToken: undefined })));
            const measuring$ = service.measureBucket(connection, 'b');

            const first = await lastValueFrom(measuring$);
            const second = await lastValueFrom(measuring$);

            expect(first.objects).toBe(10);
            expect(second.objects).toBe(10);
            // Not merely "not doubled": the connector must be asked afresh by the SECOND
            // subscription too. A loop built outside a `defer` calls it once when
            // `measureBucket` itself is invoked, then only replays that one call's result to
            // every subscriber — which happens to keep this test's totals from doubling even
            // though the source was never asked again.
            expect(connector.measureBucketChunk).toHaveBeenCalledTimes(2);
        });

        it('reports the measurement once per press, with completed false when it paused', async () => {
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 10, objects: 5, nextToken: undefined })));
            await lastValueFrom(service.measureBucket(connection, 'b'));
            expect(analytics.trackBucketMeasure).toHaveBeenCalledTimes(1);
            expect(analytics.trackBucketMeasure).toHaveBeenCalledWith({ connectionKind: 'device', source: 'walk', objects: 5, passes: 1, completed: true });

            analytics.trackBucketMeasure.mockClear();
            connector.measureBucketChunk.mockReturnValue(of(bucketChunk({ bytes: 10, objects: MEASURE_CEILING_OBJECTS, nextToken: 'more' })));
            await lastValueFrom(service.measureBucket(connection, 'b'));
            expect(analytics.trackBucketMeasure).toHaveBeenCalledTimes(1);
            expect(analytics.trackBucketMeasure).toHaveBeenCalledWith(expect.objectContaining({ completed: false }));
        });

        it('is not wrapped outside the Angular zone', () => {
            const zone = TestBed.inject(NgZone);
            let calledInZone: boolean | undefined;
            connector.measureBucketChunk.mockImplementation(() => {
                calledInZone = NgZone.isInAngularZone();
                return throwError(() => httpError(401));
            });

            zone.run(() => service.measureBucket(connection, 'b').subscribe({ error: () => undefined }));

            expect(calledInZone).toBe(true);
        });
    });

    describe('readMetrics', () => {
        const metrics = (overrides: Partial<BucketMetrics> = {}): BucketMetrics => ({ bucket: 'b', bytes: 9000, objects: 900, reportedAt: daysAgo(1), ...overrides });

        it('stores the reading as complete, with the datapoint\'s own timestamp, and tracks it once', async () => {
            connector.readBucketMetrics.mockReturnValue(of(metrics()));
            vi.spyOn(store, 'setSize');

            const size = await firstValueFrom(service.readMetrics(connection, 'b'));

            expect(size).toEqual(expect.objectContaining({
                bucket: 'b', bytes: 9000, objects: 900, source: 'metrics',
                partial: false, passes: 1, startedAt: daysAgo(1), measuredAt: daysAgo(1),
            }));
            expect(store.setSize).toHaveBeenCalledTimes(1);
            expect(store.setSize).toHaveBeenCalledWith('c1', 'b', expect.objectContaining({ source: 'metrics' }), { force: true });
            expect(analytics.trackBucketMeasure).toHaveBeenCalledTimes(1);
            expect(analytics.trackBucketMeasure).toHaveBeenCalledWith({ connectionKind: 'device', source: 'metrics', objects: 900, passes: 1, completed: true });
        });

        it('still delivers the reading when the store write fails', async () => {
            connector.readBucketMetrics.mockReturnValue(of(metrics()));
            vi.spyOn(store, 'setSize').mockReturnValue(Promise.reject(new Error('quota')));
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            const size = await firstValueFrom(service.readMetrics(connection, 'b'));

            expect(size.objects).toBe(900);
            expect(console.warn).toHaveBeenCalled();
        });
    });
});
