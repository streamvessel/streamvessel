import { FakeKeyValueStorage } from '../../../service/runtime/testing/fake-key-value-storage';
import { BucketSize } from './dto/bucket-size';
import { ExposureSummary, MaintenanceResultStore, MaintenanceSummary, SIZE_WRITE_INTERVAL_MS, touches } from './maintenance-result.store';
import { HistorySize } from './dto/history-size';

describe('MaintenanceResultStore', () => {
    const summary: MaintenanceSummary = { checkedAt: '2026-09-20T10:00:00Z', total: 3, stale: 1, bucketsChecked: 2, bucketsFailed: 0 };
    const exposure: ExposureSummary = { checkedAt: '2026-09-20T10:00:00Z', publicBuckets: ['b1'], checked: 2, unknown: 0 };
    const size = (bucket: string, objects: number): BucketSize => ({
        bucket, bytes: objects * 100, objects, source: 'walk', partial: false, passes: 1,
        startedAt: '2026-09-20T10:00:00Z', measuredAt: '2026-09-20T10:00:00Z',
    });
    let storage: FakeKeyValueStorage;
    let store: MaintenanceResultStore;

    beforeEach(() => {
        storage = new FakeKeyValueStorage();
        store = new MaintenanceResultStore(storage);
    });

    it('keeps one summary per connection under its own prefix', async () => {
        await store.set('c1', summary);

        expect(await store.get('c1')).toEqual(summary);
        expect(storage.store.has('maintenance_result/c1')).toBe(true);
        expect(await store.all()).toEqual({ c1: summary });
    });

    it('forgets a connection', async () => {
        await store.set('c1', summary);
        await store.remove('c1');

        expect(await store.get('c1')).toBeUndefined();
        expect(await store.all()).toEqual({});
    });

    it('keeps one exposure summary per connection under its own prefix', async () => {
        await store.setExposure('c1', exposure);

        expect(await store.getExposure('c1')).toEqual(exposure);
        expect(storage.store.has('maintenance_exposure/c1')).toBe(true);
        expect(await store.allExposure()).toEqual({ c1: exposure });
    });

    // The bug this task fixes: remove() used to delete only the upload-summary key, leaving
    // the exposure summary (and any future maintenance record) behind after a connection was
    // deleted.
    it('forgets both maintenance record kinds for a connection on remove', async () => {
        await store.set('c1', summary);
        await store.setExposure('c1', exposure);

        await store.remove('c1');

        expect(await store.get('c1')).toBeUndefined();
        expect(await store.getExposure('c1')).toBeUndefined();
        expect(await store.all()).toEqual({});
        expect(await store.allExposure()).toEqual({});
    });

    // A connection checked for exposure but never checked for uploads holds only one of the two
    // records. Removing it must still clear what is there rather than skipping on the absence of
    // the other — the record kinds are independent, and a connection id can be reused.
    it('forgets a connection that holds only one of the two records', async () => {
        await store.setExposure('c1', exposure);

        await store.remove('c1');

        expect(await store.getExposure('c1')).toBeUndefined();
        expect(await store.allExposure()).toEqual({});
    });

    // The web adapter's change stream is the `storage` event, which never fires in the tab
    // that wrote. The store must announce its own writes itself.
    it('announces its own writes even when the storage does not echo them', async () => {
        let changes = 0;
        store.changes$.subscribe(() => changes++);

        await store.set('c1', summary);
        await store.remove('c1');
        await store.dismiss({ dismissedTotal: 3, dismissedStale: 1, dismissedPublic: 0 });

        expect(changes).toBe(3);
    });

    // The merged stream shares the `maintenance_` prefix with the upload-summary writes, but
    // that must not be assumed — assert the exposure write is actually carried.
    it('announces an exposure write even when the storage does not echo it', async () => {
        let changes = 0;
        store.changes$.subscribe(() => changes++);

        await store.setExposure('c1', exposure);

        expect(changes).toBe(1);
    });

    it('relays a write that arrived from another context', () => {
        let changes = 0;
        store.changes$.subscribe(() => changes++);

        storage.changes$.next({ key: 'maintenance_result/c9', value: summary });
        storage.changes$.next({ key: 'explorer_workspace', value: {} });

        expect(changes).toBe(1);
    });

    it('stores the banner dismissal', async () => {
        await store.dismiss({ dismissedTotal: 3, dismissedStale: 1, dismissedPublic: 2 });

        expect(await store.getDismissal()).toEqual({ dismissedTotal: 3, dismissedStale: 1, dismissedPublic: 2 });
    });

    describe('sizes', () => {
        beforeEach(() => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-09-20T10:00:00Z'));
        });

        afterEach(() => vi.useRealTimers());

        it('keeps one size record per connection AND bucket under its own prefix', async () => {
            await store.setSize('c1', 'b1', size('b1', 5));

            expect(await store.getSize('c1', 'b1')).toEqual(size('b1', 5));
            expect(storage.store.has('maintenance_size/c1/b1')).toBe(true);
        });

        it('keys allSizes by bucket name with the prefix stripped, and excludes another connection', async () => {
            await store.setSize('c1', 'b1', size('b1', 5));
            await store.setSize('c1', 'b2', size('b2', 9));
            await store.setSize('c9', 'b1', size('b1', 1));

            expect(await store.allSizes('c1')).toEqual({ b1: size('b1', 5), b2: size('b2', 9) });
        });

        it('throttles a second write to the same connection+bucket inside the window to one storage write', async () => {
            vi.spyOn(storage, 'set');

            await store.setSize('c1', 'b1', size('b1', 1));
            await store.setSize('c1', 'b1', size('b1', 2));

            expect(storage.set).toHaveBeenCalledTimes(1);
            expect(await store.getSize('c1', 'b1')).toEqual(size('b1', 1));
        });

        it('always writes when the caller forces it, even inside the window', async () => {
            vi.spyOn(storage, 'set');

            await store.setSize('c1', 'b1', size('b1', 1));
            await store.setSize('c1', 'b1', size('b1', 2), { force: true });

            expect(storage.set).toHaveBeenCalledTimes(2);
            expect(await store.getSize('c1', 'b1')).toEqual(size('b1', 2));
        });

        it('writes again once the window has passed', async () => {
            vi.spyOn(storage, 'set');

            await store.setSize('c1', 'b1', size('b1', 1));
            vi.advanceTimersByTime(SIZE_WRITE_INTERVAL_MS);
            await store.setSize('c1', 'b1', size('b1', 2));

            expect(storage.set).toHaveBeenCalledTimes(2);
            expect(await store.getSize('c1', 'b1')).toEqual(size('b1', 2));
        });

        // The throttle is per (connection, bucket) pair — a second bucket's first write must
        // never be throttled by the first bucket's, or a second measurement started moments
        // after the first would silently lose its first reading.
        it('never throttles a second bucket against the first bucket\'s window', async () => {
            vi.spyOn(storage, 'set');

            await store.setSize('c1', 'b1', size('b1', 1));
            await store.setSize('c1', 'b2', size('b2', 1));

            expect(storage.set).toHaveBeenCalledTimes(2);
        });

        it('refreshes the window on a forced write, so the next unforced write inside it is skipped', async () => {
            vi.spyOn(storage, 'set');

            await store.setSize('c1', 'b1', size('b1', 1));
            vi.advanceTimersByTime(SIZE_WRITE_INTERVAL_MS);
            await store.setSize('c1', 'b1', size('b1', 2), { force: true });
            await store.setSize('c1', 'b1', size('b1', 3));

            expect(storage.set).toHaveBeenCalledTimes(2);
            expect(await store.getSize('c1', 'b1')).toEqual(size('b1', 2));
        });

        // Same `ownWrites` subject, same `maintenance_` prefix subscription as every other
        // record kind — pinned rather than assumed, because the key scheme is what makes it true.
        it('announces a size write on changes$', async () => {
            let changes = 0;
            store.changes$.subscribe(() => changes++);

            await store.setSize('c1', 'b1', size('b1', 1));

            expect(changes).toBe(1);
        });

        it('sweeps every maintenance_size/<connectionId>/* key by prefix on remove, leaving another connection\'s size records alone', async () => {
            await store.set('c1', summary);
            await store.setExposure('c1', exposure);
            await store.setSize('c1', 'b1', size('b1', 1));
            await store.setSize('c1', 'b2', size('b2', 2));
            await store.setSize('c9', 'b1', size('b1', 9));

            await store.remove('c1');

            expect(await store.get('c1')).toBeUndefined();
            expect(await store.getExposure('c1')).toBeUndefined();
            expect(await store.allSizes('c1')).toEqual({});
            expect(await store.allSizes('c9')).toEqual({ b1: size('b1', 9) });
        });

        it('clears the throttle window for swept keys on remove, so a write right after is not skipped', async () => {
            vi.spyOn(storage, 'set');

            await store.setSize('c1', 'b1', size('b1', 1));
            await store.remove('c1');
            await store.setSize('c1', 'b1', size('b1', 2));

            expect(storage.set).toHaveBeenCalledTimes(2);
            expect(await store.getSize('c1', 'b1')).toEqual(size('b1', 2));
        });
    });

    describe('history sizes', () => {
        const history = (bucket: string, bytes: number): HistorySize => ({
            bucket, noncurrentBytes: bytes, noncurrentVersions: 1, deleteMarkers: 0, partial: false, passes: 1,
            startedAt: '2026-09-20T10:00:00Z', measuredAt: '2026-09-20T10:00:00Z', expiryRule: false,
        });

        it('keeps one history reading per bucket, keyed by bucket, and announces it', async () => {
            const keys: (string | undefined)[] = [];
            store.keyChanges$.subscribe(key => keys.push(key));

            await store.setHistory('c1', 'b1', history('b1', 5));
            await store.setHistory('c9', 'b1', history('b1', 9));

            expect(await store.allHistories('c1')).toEqual({ b1: history('b1', 5) });
            expect(keys.some(key => touches(key, 'history', 'c1'))).toBe(true);
            expect(touches('maintenance_size/c1/b1', 'history', 'c1')).toBe(false);
        });

        it('sweeps the history readings with the connection', async () => {
            await store.setHistory('c1', 'b1', history('b1', 5));
            await store.setHistory('c9', 'b1', history('b1', 9));

            await store.remove('c1');

            expect(await store.allHistories('c1')).toEqual({});
            expect(await store.allHistories('c9')).toEqual({ b1: history('b1', 9) });
        });
    });
});
