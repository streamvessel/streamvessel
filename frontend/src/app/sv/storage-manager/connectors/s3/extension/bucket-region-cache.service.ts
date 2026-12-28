import { Injectable } from '@angular/core';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';

// Deliberately not `bucket_*`: S3StateService.isManagedKey claims that prefix and would sweep
// these keys into its own snapshot.
const BUCKET_REGION_PREFIX = 's3_region_';

/**
 * Per-(connection, bucket) region hints, persisted: a presigned URL has no request to redirect, so
 * it must be signed in the right region first time. Keyed per bucket because one account spreads
 * buckets across regions. Hints only — a stale one costs one redirect, which `S3ClientService`'s
 * learner middleware corrects.
 */
@Injectable({
    providedIn: 'root'
})
export class BucketRegionCacheService {

    // What is known of each bucket's region this session. `persisted: false` marks a region taken
    // without confirmation (`assume`), so a later `set` of the same region still stores it. A
    // null region is a known miss, so repeat lookups skip storage.
    private readonly memo = new Map<string, { region: string | null; persisted: boolean }>();

    constructor(private storage: KeyValueStorage) {
    }

    async get(connectionId: string, bucket: string): Promise<string | undefined> {
        if (!connectionId || !bucket) {
            return undefined;
        }
        const key = BucketRegionCacheService.key(connectionId, bucket);
        const known = this.memo.get(key);
        if (known) {
            return known.region ?? undefined;
        }
        try {
            const stored = await this.storage.get<string>(key);
            // An `assume` made while storage answered stands.
            if (!this.memo.has(key)) {
                this.memo.set(key, { region: stored ?? null, persisted: true });
            }
            return this.memo.get(key).region ?? undefined;
        } catch (err) {
            console.warn('[BucketRegionCache] failed to read', key, err);
            return undefined;
        }
    }

    async set(connectionId: string, bucket: string, region: string): Promise<void> {
        if (!connectionId || !bucket || !region) {
            return;
        }
        const key = BucketRegionCacheService.key(connectionId, bucket);
        const known = this.memo.get(key);
        if (known?.persisted && known.region === region) {
            return;
        }
        this.memo.set(key, { region, persisted: true });
        try {
            await this.storage.set(key, region);
        } catch (err) {
            console.warn('[BucketRegionCache] failed to persist', key, err);
        }
    }

    /**
     * Takes `region` as the bucket's for this session only, when nothing could confirm it, so the
     * probe is not repeated for every part of an upload; never stored, and never over a region
     * that was.
     */
    assume(connectionId: string, bucket: string, region: string): void {
        if (!connectionId || !bucket || !region) {
            return;
        }
        const key = BucketRegionCacheService.key(connectionId, bucket);
        if (!this.memo.get(key)?.region || !this.memo.get(key).persisted) {
            this.memo.set(key, { region, persisted: false });
        }
    }

    async clearConnection(connectionId: string): Promise<void> {
        if (!connectionId) {
            return;
        }
        const prefix = BucketRegionCacheService.key(connectionId, '');
        try {
            const stored = await this.storage.getAllWithPrefix(prefix);
            await Promise.all(Object.keys(stored).map(key => this.storage.remove(key)));
        } catch (err) {
            console.warn('[BucketRegionCache] failed to clear', connectionId, err);
        }
        // Sweep the memo last. Swept first, a get() landing mid-clear misses the memo, reads the
        // row still in storage and re-memoises it permanently — the removal that follows only
        // touches storage. Sweeping after means such a read either hits the memo, or is undone here.
        [...this.memo.keys()]
            .filter(key => key.startsWith(prefix))
            .forEach(key => this.memo.delete(key));
    }

    // Bucket names cannot contain ':', so connection + bucket can't collide across keys.
    private static key(connectionId: string, bucket: string): string {
        return `${BUCKET_REGION_PREFIX}${connectionId}:${bucket}`;
    }
}
