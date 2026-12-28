import { Inject, Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subscription } from 'rxjs';
import { COST_PROMPT_INTERVAL, MAX_COST_PROMPTS, MatchOptions, SearchCacheEntry, SearchScope, buildScopeKey } from './types';
import { S3Object } from '../service/dto/s3-object';
import { ListPage } from '../service/dto/list-page';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { S3StateService } from '../service/s3-state.service';

interface CacheRecord {
    subject: BehaviorSubject<SearchCacheEntry>;
    innerSub?: Subscription;
}

@Injectable({ providedIn: 'root' })
export class BucketSearchService {
    private readonly cache = new Map<string, CacheRecord>();

    constructor(
        private readonly storage: ConnectorRegistry,
        private readonly state: S3StateService,
        @Inject(COST_PROMPT_INTERVAL) private readonly costPromptInterval: number,
        @Inject(MAX_COST_PROMPTS) private readonly maxCostPrompts: number,
    ) {}

    fetch(scope: SearchScope): Observable<SearchCacheEntry> {
        const scopeKey = buildScopeKey(scope);
        const existing = this.cache.get(scopeKey);
        if (existing) {
            return existing.subject.asObservable();
        }

        const initial: SearchCacheEntry = {
            scopeKey,
            files: [],
            status: 'scanning',
            scannedCount: 0,
            pageCount: 0,
            promptsShown: 0,
            nextPromptAt: this.costPromptInterval,
        };
        const subject = new BehaviorSubject<SearchCacheEntry>(initial);
        const record: CacheRecord = { subject };
        this.cache.set(scopeKey, record);

        this.startScan(scope, record);

        return subject.asObservable();
    }

    continueScan(scope: SearchScope, rememberChoice: boolean): void {
        const record = this.cache.get(buildScopeKey(scope));
        if (!record) return;
        const prev = record.subject.value;
        if (prev.status !== 'paused-cost') return;

        if (rememberChoice) {
            this.state.saveAlwaysContinueScan(scope.storageDescriptor.connectionId, true);
        }

        const newPromptsShown = prev.promptsShown + 1;
        const newNextPromptAt = newPromptsShown >= this.maxCostPrompts
            ? Infinity
            : prev.scannedCount + this.costPromptInterval * Math.pow(2, newPromptsShown);

        record.subject.next({
            ...prev,
            status: 'scanning',
            promptsShown: newPromptsShown,
            nextPromptAt: newNextPromptAt,
        });

        // Resuming the scan `appendPage` unsubscribed at the cost prompt — not
        // fetching "the next page". From the token on, the operation drains itself.
        this.startScan(scope, record, prev.nextContinuationToken);
    }

    stopScan(scope: SearchScope): void {
        const record = this.cache.get(buildScopeKey(scope));
        if (!record) return;
        const prev = record.subject.value;
        if (prev.status === 'complete' || prev.status === 'cancelled' || prev.status === 'error') return;
        record.innerSub?.unsubscribe();
        record.innerSub = undefined;
        record.subject.next({ ...prev, status: 'cancelled' });
    }

    invalidate(connectionId: string, bucket?: string): void {
        const prefix = bucket ? `${connectionId}|${bucket}|` : `${connectionId}|`;
        for (const key of Array.from(this.cache.keys())) {
            if (key.startsWith(prefix)) {
                const record = this.cache.get(key);
                record?.innerSub?.unsubscribe();
                this.cache.delete(key);
            }
        }
    }

    invalidateScope(scope: SearchScope): void {
        const key = buildScopeKey(scope);
        const record = this.cache.get(key);
        record?.innerSub?.unsubscribe();
        this.cache.delete(key);
    }

    isAlwaysContinue(connectionId: string): boolean {
        return this.state.getAlwaysContinueScan(connectionId);
    }

    resetAlwaysContinue(connectionId: string): void {
        this.state.saveAlwaysContinueScan(connectionId, false);
    }

    filter(entry: SearchCacheEntry, query: string, opts: MatchOptions): S3Object[] {
        const files = entry.files.filter(o => !o.key.endsWith('/'));
        if (!query) {
            return files;
        }
        const target = (o: S3Object) => opts.matchFullPath ? o.key : (o.key.split('/').pop() ?? '');
        if (opts.wildcards) {
            const regex = this.compileGlob(query);
            return files.filter(o => regex.test(target(o)));
        }
        const q = query.toLowerCase();
        return files.filter(o => target(o).toLowerCase().includes(q));
    }

    private startScan(scope: SearchScope, record: CacheRecord, startToken?: string): void {
        // No hostAccess wrapper here. recoverByConnectionId throws
        // "Connection not found" for any connection without a local record — i.e.
        // every web connection — and the S3 connector's dispatcher already applies
        // grant recovery on the local branch and bypasses it on the cloud one.
        record.innerSub = this.storage.for(scope.storageDescriptor)
            .listPaged(
                scope.storageDescriptor,
                scope.prefix,
                startToken,
            )
            .subscribe({
                next: page => this.appendPage(scope, record, page),
                error: err => this.fail(record, err),
                complete: () => this.complete(record),
            });
    }

    private appendPage(scope: SearchScope, record: CacheRecord, page: ListPage): void {
        const prev = record.subject.value;
        const newScannedCount = prev.scannedCount + page.files.length;
        const next: SearchCacheEntry = {
            ...prev,
            files: [...prev.files, ...page.files],
            scannedCount: newScannedCount,
            pageCount: prev.pageCount + 1,
            nextContinuationToken: page.nextContinuationToken,
        };

        const shouldPrompt =
            !this.state.getAlwaysContinueScan(scope.storageDescriptor.connectionId)
            && newScannedCount >= prev.nextPromptAt
            && page.nextContinuationToken != null;

        if (shouldPrompt) {
            record.subject.next({ ...next, status: 'paused-cost' });
            record.innerSub?.unsubscribe();
            record.innerSub = undefined;
        } else {
            record.subject.next(next);
        }
    }

    private complete(record: CacheRecord): void {
        const prev = record.subject.value;
        if (prev.status === 'scanning') {
            record.subject.next({ ...prev, status: 'complete' });
        }
    }

    private fail(record: CacheRecord, err: any): void {
        const prev = record.subject.value;
        record.subject.next({ ...prev, status: 'error', error: err?.message ?? String(err) });
    }

    private compileGlob(query: string): { test(name: string): boolean } {
        const pattern = query.split('').map(foldCase);
        return { test: name => globMatch(pattern, name.split('').map(foldCase)) };
    }
}

/** One UTF-16 unit compared without case, as a non-Unicode `/i` regex does: σ and ς match, İ stays one unit. */
function foldCase(unit: string): string {
    const upper = unit.toUpperCase();
    return upper.length === 1 && !(unit.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128) ? upper : unit;
}

/** `*` and `?` matched in linear time; a regular expression backtracks on `*a*a*a*b`. */
function globMatch(pattern: readonly string[], text: readonly string[]): boolean {
    let p = 0;
    let t = 0;
    let star = -1;
    let resume = 0;
    while (t < text.length) {
        if (pattern[p] === '*') {
            star = p++;
            resume = t;
        } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
            p++;
            t++;
        } else if (star >= 0) {
            p = star + 1;
            t = ++resume;
        } else {
            return false;
        }
    }
    while (pattern[p] === '*') p++;
    return p === pattern.length;
}
