import { TestBed } from '@angular/core/testing';
import { Subject, of } from 'rxjs';
import { BucketSearchService } from './bucket-search.service';
import { COST_PROMPT_INTERVAL, MAX_COST_PROMPTS, SearchCacheEntry } from './types';
import { S3Object } from '../service/dto/s3-object';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { fakeConnector } from '../connectors/testing/fake-connector';
import { S3StateService } from '../service/s3-state.service';
import { fakeRegistry } from '../connectors/testing/fake-registry';
import { spyObj } from '../../../../testing/spy-obj';

function entryOf(keys: string[]): SearchCacheEntry {
    const files: S3Object[] = keys.map(k => ({ bucket: 'b', key: k, size: 1, lastModified: '' } as S3Object));
    return {
        scopeKey: 'x', files, status: 'complete', scannedCount: files.length, pageCount: 1,
        promptsShown: 0, nextPromptAt: Infinity,
    };
}

describe('BucketSearchService.filter', () => {
    let service: BucketSearchService;

    beforeEach(() => {
        service = makeMockedService().service;
    });

    it('returns all non-placeholder files for empty query', () => {
        const e = entryOf(['a.txt', 'sub/', 'sub/b.txt']);
        const r = service.filter(e, '', { matchFullPath: false, wildcards: false });
        expect(r.map(f => f.key)).toEqual(['a.txt', 'sub/b.txt']);
    });

    it('does case-insensitive substring on name by default', () => {
        const e = entryOf(['Invoice-01.pdf', 'README.md', 'invoice-02.pdf']);
        const r = service.filter(e, 'invoice', { matchFullPath: false, wildcards: false });
        expect(r.map(f => f.key).sort()).toEqual(['Invoice-01.pdf', 'invoice-02.pdf']);
    });

    it('substring on name does not match path segments when matchFullPath=false', () => {
        const e = entryOf(['Q1/foo.pdf', 'q1.pdf']);
        const r = service.filter(e, 'q1', { matchFullPath: false, wildcards: false });
        expect(r.map(f => f.key)).toEqual(['q1.pdf']);
    });

    it('matchFullPath=true matches against the full key', () => {
        const e = entryOf(['Q1/foo.pdf', 'q1.pdf']);
        const r = service.filter(e, 'q1', { matchFullPath: true, wildcards: false });
        expect(r.map(f => f.key).sort()).toEqual(['Q1/foo.pdf', 'q1.pdf']);
    });

    it('wildcards=true matches the whole name, ignoring case', () => {
        const e = entryOf(['invoice-2026.pdf', 'invoice-template.docx', 'report-2026.pdf']);
        const r = service.filter(e, 'invoice-*.pdf', { matchFullPath: false, wildcards: true });
        expect(r.map(f => f.key)).toEqual(['invoice-2026.pdf']);
    });

    it('wildcards=true ? matches a single character', () => {
        const e = entryOf(['q1.csv', 'q12.csv']);
        const r = service.filter(e, 'q?.csv', { matchFullPath: false, wildcards: true });
        expect(r.map(f => f.key)).toEqual(['q1.csv']);
    });

    it('wildcards=false matches * and ? literally', () => {
        const e = entryOf(['report*final.pdf', 'reportXfinal.pdf']);
        const r = service.filter(e, 'report*final', { matchFullPath: false, wildcards: false });
        expect(r.map(f => f.key)).toEqual(['report*final.pdf']);
    });

    it('wildcards=true escapes other regex metachars', () => {
        const e = entryOf(['file.(1).txt', 'fileX1Xtxt']);
        const r = service.filter(e, 'file.(*)*.txt', { matchFullPath: false, wildcards: true });
        expect(r.map(f => f.key)).toEqual(['file.(1).txt']);
    });

    it('wildcards=true treats * as a wildcard even where the name holds a literal *', () => {
        const e = entryOf(['a*bc', 'a*b']);
        const r = service.filter(e, 'a*c', { matchFullPath: false, wildcards: true });
        expect(r.map(f => f.key)).toEqual(['a*bc']);
    });

    it('wildcards=true ignores case per character, as before', () => {
        const e = entryOf(['İ.txt', 'τέλος.txt', 'ab.txt']);
        expect(service.filter(e, '?.txt', { matchFullPath: false, wildcards: true }).map(f => f.key)).toEqual(['İ.txt']);
        expect(service.filter(e, '*Σ.txt', { matchFullPath: false, wildcards: true }).map(f => f.key)).toEqual(['τέλος.txt']);
    });

    it('wildcards=true rejects a long near-miss without backtracking', () => {
        const e = entryOf(['a'.repeat(5000)]);
        const r = service.filter(e, '*a*a*a*a*b', { matchFullPath: false, wildcards: true });
        expect(r).toEqual([]);
    });

    it('never returns folder placeholders, regardless of options', () => {
        const e = entryOf(['media/', 'media/clip.mp4', 'photos/']);
        for (const opts of [
            { matchFullPath: false, wildcards: false },
            { matchFullPath: true, wildcards: false },
            { matchFullPath: false, wildcards: true },
            { matchFullPath: true, wildcards: true },
        ]) {
            const r = service.filter(e, '', opts);
            expect(r.every(f => !f.key.endsWith('/'))).toBe(true);
        }
    });
});

function makeMockedService(opts: {
    isAlwaysContinue?: boolean;
    promptInterval?: number;
    maxPrompts?: number;
} = {}) {
    const dynamicS3 = fakeConnector();
    const state = spyObj<S3StateService>('S3StateService', ['getAlwaysContinueScan', 'saveAlwaysContinueScan']);

    state.getAlwaysContinueScan.mockReturnValue(opts.isAlwaysContinue ?? false);
    // Enough for `startScan` to have something to subscribe to. Tests that care
    // about pages override this before calling `fetch`.
    dynamicS3.listPaged.mockReturnValue(of({ files: [] }));

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
        providers: [
            BucketSearchService,
            { provide: ConnectorRegistry, useValue: fakeRegistry(dynamicS3) },
            { provide: S3StateService, useValue: state },
            { provide: COST_PROMPT_INTERVAL, useValue: opts.promptInterval ?? 1_000_000 },
            { provide: MAX_COST_PROMPTS, useValue: opts.maxPrompts ?? 5 },
        ],
    });

    return { service: TestBed.inject(BucketSearchService), dynamicS3, state };
}

const s3objs = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => ({ bucket: 'b', key: `k-${offset + i}`, size: 1, lastModified: '' } as S3Object));

const scope = { storageDescriptor: { connectionId: 'c1', rootId: 'b' } as any, prefix: '' };

describe('BucketSearchService.fetch — basic', () => {
    it('accumulates pages, emits new entry references, transitions to complete', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService();
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        const emissions: SearchCacheEntry[] = [];
        service.fetch(scope).subscribe(e => emissions.push(e));

        pages$.next({ files: s3objs(2), nextContinuationToken: 't1' });
        pages$.next({ files: s3objs(1, 2), nextContinuationToken: undefined });
        pages$.complete();

        setTimeout(() => {
            expect(emissions.length).toBeGreaterThanOrEqual(3);
            const last = emissions[emissions.length - 1];
            expect(last.status).toBe('complete');
            expect(last.files.map(f => f.key)).toEqual(['k-0', 'k-1', 'k-2']);
            expect(emissions[1] !== emissions[2]).toBe(true);
            expect(emissions[1].files !== emissions[2].files).toBe(true);
            resolve();
        }, 10);
    }));

    it('returns the cached subject on second fetch of same scope', () => {
        const { service, dynamicS3 } = makeMockedService();

        service.fetch(scope).subscribe();
        service.fetch(scope).subscribe();

        expect(dynamicS3.listPaged).toHaveBeenCalledTimes(1);
    });

    it('completes a single token-less page without prompting', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService({ promptInterval: 1 });
        dynamicS3.listPaged.mockReturnValue(of({ files: s3objs(3) }));

        service.fetch(scope).subscribe(entry => {
            expect(entry.status).not.toBe('paused-cost');
            if (entry.status === 'complete') {
                expect(entry.files.map(f => f.key)).toEqual(['k-0', 'k-1', 'k-2']);
                expect(entry.scannedCount).toBe(3);
                expect(entry.pageCount).toBe(1);
                expect(entry.nextContinuationToken).toBeUndefined();
                resolve();
            }
        });
    }));

    it('error from underlying observable transitions to status error', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService();
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        const emissions: SearchCacheEntry[] = [];
        service.fetch(scope).subscribe(e => emissions.push(e));

        pages$.error(new Error('boom'));

        setTimeout(() => {
            const last = emissions[emissions.length - 1];
            expect(last.status).toBe('error');
            expect(last.error).toBe('boom');
            resolve();
        }, 10);
    }));
});

describe('BucketSearchService — cost-prompt, continueScan, stopScan', () => {
    it('pauses at COST_PROMPT_INTERVAL with saved continuation token', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService({ promptInterval: 5 });
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        const emissions: SearchCacheEntry[] = [];
        service.fetch(scope).subscribe(e => emissions.push(e));

        pages$.next({ files: s3objs(3), nextContinuationToken: 't1' });
        pages$.next({ files: s3objs(3, 3), nextContinuationToken: 't2' });

        setTimeout(() => {
            const last = emissions[emissions.length - 1];
            expect(last.status).toBe('paused-cost');
            expect(last.scannedCount).toBe(6);
            expect(last.nextContinuationToken).toBe('t2');
            resolve();
        }, 10);
    }));

    it('isAlwaysContinue=true: never pauses', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService({ isAlwaysContinue: true, promptInterval: 5 });
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        const emissions: SearchCacheEntry[] = [];
        service.fetch(scope).subscribe(e => emissions.push(e));

        pages$.next({ files: s3objs(10), nextContinuationToken: 't1' });
        pages$.next({ files: s3objs(10, 10), nextContinuationToken: undefined });
        pages$.complete();

        setTimeout(() => {
            const last = emissions[emissions.length - 1];
            expect(last.status).toBe('complete');
            expect(emissions.every(e => e.status !== 'paused-cost')).toBe(true);
            resolve();
        }, 10);
    }));

    it('continueScan(scope,false): resumes from token, progressive cadence doubles', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService({ promptInterval: 5 });
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        const emissions: SearchCacheEntry[] = [];
        service.fetch(scope).subscribe(e => emissions.push(e));

        pages$.next({ files: s3objs(3), nextContinuationToken: 't1' });
        pages$.next({ files: s3objs(3, 3), nextContinuationToken: 't2' });

        setTimeout(() => {
            const beforeContinue = emissions[emissions.length - 1];
            expect(beforeContinue.status).toBe('paused-cost');

            const pages2$ = new Subject<any>();
            dynamicS3.listPaged.mockReturnValue(pages2$.asObservable());
            service.continueScan(scope, false);

            const after = (service as any).cache.get('c1|b|').subject.value;
            expect(after.status).toBe('scanning');
            expect(after.promptsShown).toBe(1);
            // gap after first prompt = 5 * 2 = 10, so next prompt at scannedCount 6 + 10 = 16
            expect(after.nextPromptAt).toBe(16);
            expect(dynamicS3.listPaged).toHaveBeenCalledWith(scope.storageDescriptor, scope.prefix, 't2');
            resolve();
        }, 10);
    }));

    it('continueScan(scope,true): calls saveAlwaysContinueScan and resumes', () => new Promise<void>(resolve => {
        const { service, dynamicS3, state } = makeMockedService({ promptInterval: 5 });
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        service.fetch(scope).subscribe();
        pages$.next({ files: s3objs(6), nextContinuationToken: 't1' });

        setTimeout(() => {
            dynamicS3.listPaged.mockReturnValue(new Subject<any>().asObservable());
            service.continueScan(scope, true);
            expect(state.saveAlwaysContinueScan).toHaveBeenCalledWith('c1', true);
            resolve();
        }, 10);
    }));

    it('continueScan after MAX_COST_PROMPTS prompts: nextPromptAt is Infinity', async () => {
        const { service, dynamicS3 } = makeMockedService({ promptInterval: 5, maxPrompts: 3 });
        const subjects: Subject<any>[] = [];
        dynamicS3.listPaged.mockImplementation(() => {
            const s = new Subject<any>();
            subjects.push(s);
            return s.asObservable();
        });

        service.fetch(scope).subscribe();
        const wait = () => new Promise(r => setTimeout(r, 5));

        // Pause #1: scannedCount=6 (>= initial 5)
        await wait();
        subjects[0].next({ files: s3objs(6), nextContinuationToken: 't0' });
        await wait();
        let state = (service as any).cache.get('c1|b|').subject.value;
        expect(state.status).toBe('paused-cost');
        expect(state.promptsShown).toBe(0);
        service.continueScan(scope, false);
        // After continue #1: promptsShown=1, nextPromptAt = 6 + 5*2 = 16

        // Pause #2: need to reach scannedCount >= 16, so emit 10 more
        await wait();
        subjects[1].next({ files: s3objs(10, 6), nextContinuationToken: 't1' });
        await wait();
        state = (service as any).cache.get('c1|b|').subject.value;
        expect(state.status).toBe('paused-cost');
        expect(state.promptsShown).toBe(1);
        service.continueScan(scope, false);
        // After continue #2: promptsShown=2, nextPromptAt = 16 + 5*4 = 36

        // Pause #3: need to reach scannedCount >= 36, so emit 20 more
        await wait();
        subjects[2].next({ files: s3objs(20, 16), nextContinuationToken: 't2' });
        await wait();
        state = (service as any).cache.get('c1|b|').subject.value;
        expect(state.status).toBe('paused-cost');
        expect(state.promptsShown).toBe(2);
        service.continueScan(scope, false);
        // After continue #3: promptsShown=3 (== maxPrompts), nextPromptAt = Infinity

        await wait();
        state = (service as any).cache.get('c1|b|').subject.value;
        expect(state.promptsShown).toBe(3);
        expect(state.nextPromptAt).toBe(Infinity);
    });

    it('stopScan from scanning: status cancelled, files retained', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService();
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        service.fetch(scope).subscribe();
        pages$.next({ files: s3objs(2), nextContinuationToken: 't1' });

        setTimeout(() => {
            service.stopScan(scope);
            const last = (service as any).cache.get('c1|b|').subject.value;
            expect(last.status).toBe('cancelled');
            expect(last.files.length).toBe(2);
            resolve();
        }, 10);
    }));

    it('stopScan from paused-cost: status cancelled', () => new Promise<void>(resolve => {
        const { service, dynamicS3 } = makeMockedService({ promptInterval: 5 });
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        service.fetch(scope).subscribe();
        pages$.next({ files: s3objs(6), nextContinuationToken: 't1' });

        setTimeout(() => {
            expect((service as any).cache.get('c1|b|').subject.value.status).toBe('paused-cost');
            service.stopScan(scope);
            expect((service as any).cache.get('c1|b|').subject.value.status).toBe('cancelled');
            resolve();
        }, 10);
    }));

    // fetch starts the scan synchronously, so an immediate stopScan really
    // unsubscribes it. Both waits matter: stopScan must run in the same tick as
    // fetch (that is the case that used to be broken), and the page must be
    // emitted a tick LATER — a scan started asynchronously would not have
    // subscribed yet at stop time, and would then append the page over the
    // cancelled entry. Emitting immediately passes either way and proves nothing.
    it('stopScan immediately after fetch tears the scan down', async () => {
        const { service, dynamicS3 } = makeMockedService();
        const pages$ = new Subject<any>();
        dynamicS3.listPaged.mockReturnValue(pages$.asObservable());

        service.fetch(scope).subscribe();
        service.stopScan(scope);

        await new Promise(r => setTimeout(r, 5));
        pages$.next({ files: s3objs(2) });

        const last = (service as any).cache.get('c1|b|').subject.value;
        expect(last.status).toBe('cancelled');
        expect(last.files.length).toBe(0);
    });
});

describe('BucketSearchService — invalidate + always-continue API', () => {
    it('invalidate(connectionId) clears all scopes for that connection', () => {
        const { service } = makeMockedService();

        const a = { storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any, prefix: '' };
        const b = { storageDescriptor: { connectionId: 'c1', rootId: 'b2' } as any, prefix: 'p/' };
        const c = { storageDescriptor: { connectionId: 'c2', rootId: 'b3' } as any, prefix: '' };
        service.fetch(a).subscribe();
        service.fetch(b).subscribe();
        service.fetch(c).subscribe();

        service.invalidate('c1');

        expect((service as any).cache.size).toBe(1);
        expect((service as any).cache.has('c2|b3|')).toBe(true);
    });

    it('invalidate(connectionId, bucket) only clears that bucket', () => {
        const { service } = makeMockedService();

        const a = { storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any, prefix: '' };
        const b = { storageDescriptor: { connectionId: 'c1', rootId: 'b2' } as any, prefix: '' };
        service.fetch(a).subscribe();
        service.fetch(b).subscribe();

        service.invalidate('c1', 'b1');

        expect((service as any).cache.has('c1|b1|')).toBe(false);
        expect((service as any).cache.has('c1|b2|')).toBe(true);
    });

    it('invalidateScope clears one scope', () => {
        const { service } = makeMockedService();

        const a = { storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any, prefix: 'x/' };
        const b = { storageDescriptor: { connectionId: 'c1', rootId: 'b1' } as any, prefix: 'y/' };
        service.fetch(a).subscribe();
        service.fetch(b).subscribe();

        service.invalidateScope(a);

        expect((service as any).cache.has('c1|b1|x/')).toBe(false);
        expect((service as any).cache.has('c1|b1|y/')).toBe(true);
    });

    it('isAlwaysContinue / resetAlwaysContinue delegate to the state service', () => {
        const { service, state } = makeMockedService();
        expect(service.isAlwaysContinue('c1')).toBe(false);

        state.getAlwaysContinueScan.mockReturnValue(true);
        expect(service.isAlwaysContinue('c1')).toBe(true);

        service.resetAlwaysContinue('c1');
        expect(state.saveAlwaysContinueScan).toHaveBeenCalledWith('c1', false);
    });
});

// The scope prefix arrives absolute; a second conversion here would scan
// 'team/team/sub/'.
describe('BucketSearchService.fetch — scoped connection (rootPrefix)', () => {
    const scopedSd = { connectionId: 'c1', rootId: 'b', rootPrefix: 'team/' } as any;

    it('passes an absolute scan prefix through unchanged', () => {
        const { service, dynamicS3 } = makeMockedService();
        service.fetch({ storageDescriptor: scopedSd, prefix: 'team/sub/' }).subscribe();
        expect(dynamicS3.listPaged).toHaveBeenCalledWith(scopedSd, 'team/sub/', undefined);
    });

    it('"entire bucket" scans the connection root the caller supplied', () => {
        const { service, dynamicS3 } = makeMockedService();
        service.fetch({ storageDescriptor: scopedSd, prefix: 'team/' }).subscribe();
        expect(dynamicS3.listPaged).toHaveBeenCalledWith(scopedSd, 'team/', undefined);
    });

    it('unscoped connection: prefix is passed through unchanged', () => {
        const { service, dynamicS3 } = makeMockedService();
        const sd = { connectionId: 'c1', rootId: 'b' } as any;
        service.fetch({ storageDescriptor: sd, prefix: 'sub/' }).subscribe();
        expect(dynamicS3.listPaged).toHaveBeenCalledWith(sd, 'sub/', undefined);
    });
});
