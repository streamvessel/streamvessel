import type { Mock, MockedObject } from 'vitest';
import { EntryIconComponent } from '../common/entry-icon/entry-icon.component';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { CheckboxModule } from 'primeng/checkbox';
import { InputTextModule } from 'primeng/inputtext';
import { NgxFilesizeModule } from 'ngx-filesize';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { BucketSearchDialogComponent } from './bucket-search-dialog.component';
import { BucketSearchService } from './bucket-search.service';
import { MAX_DISPLAYED_MATCHES, SearchCacheEntry } from './types';
import { S3Object } from '../service/dto/s3-object';
import { DeleteObjectService } from '../file-actions/delete-object/delete-object.service';
import { ActionOverlayService } from '../file-actions/action-overlay.service';
import { FileDatePipe } from '../common/file-date.pipe';
import { ExplorerChange } from '../common/explorer-change';
import { ExplorerItem, parentOf } from '../common/explorer-item';
import { spyObj } from '../../../../testing/spy-obj';
import { providePrimeNG } from 'primeng/config';
import { page, userEvent } from 'vitest/browser';
import { primeNgConfig } from '../../../service/primeng-theme';

function makeEntry(overrides: Partial<SearchCacheEntry> = {}): SearchCacheEntry {
    return {
        scopeKey: 'c1|b|p/',
        files: [],
        status: 'scanning',
        scannedCount: 0,
        pageCount: 0,
        promptsShown: 0,
        nextPromptAt: 1000,
        ...overrides,
    };
}

function searchServiceSpy(): MockedObject<BucketSearchService> {
    const service = spyObj<BucketSearchService>('BucketSearchService', [
        'fetch', 'filter', 'invalidateScope', 'continueScan', 'stopScan', 'isAlwaysContinue', 'resetAlwaysContinue'
    ]);
    service.isAlwaysContinue.mockReturnValue(false);
    return service;
}

/** Builds the dialog over `service`, showing at most `maxMatches` rows, and opens it on `scope`. */
async function openDialog(
    service: MockedObject<BucketSearchService>, scope: any,
    { maxMatches = 2, deleteChanges = new Subject<ExplorerChange>(), providers = [] as any[] } = {},
): Promise<ComponentFixture<BucketSearchDialogComponent>> {
    await TestBed.configureTestingModule({
        imports: [
            FormsModule, NoopAnimationsModule, DialogModule, ButtonModule,
            ScrollingModule, CheckboxModule, InputTextModule, NgxFilesizeModule,
        ],
        declarations: [BucketSearchDialogComponent, FileDatePipe, EntryIconComponent],
        providers: [
            ...providers,
            { provide: BucketSearchService, useValue: service },
            { provide: MAX_DISPLAYED_MATCHES, useValue: maxMatches },
            { provide: DeleteObjectService, useValue: { changes$: deleteChanges } },
            ActionOverlayService,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(BucketSearchDialogComponent);
    fixture.componentInstance.scope = scope;
    fixture.componentInstance.visible = true;
    fixture.componentInstance.ngOnChanges({
        visible: { currentValue: true, previousValue: false, firstChange: true, isFirstChange: () => true },
    });
    fixture.detectChanges();
    return fixture;
}

describe('BucketSearchDialogComponent', () => {
    let fixture: ComponentFixture<BucketSearchDialogComponent>;
    let component: BucketSearchDialogComponent;
    let service: MockedObject<BucketSearchService>;
    let entrySubject: BehaviorSubject<SearchCacheEntry>;
    let deleteChanges: Subject<ExplorerChange>;

    const scope = {
        storageDescriptor: { connectionId: 'c1', rootId: 'b' } as any,
        prefix: 'p/',
    };
    const s3obj = (key: string): S3Object => ({ bucket: 'b', key, size: 1, lastModified: '' } as S3Object);

    beforeEach(async () => {
        deleteChanges = new Subject<ExplorerChange>();
        entrySubject = new BehaviorSubject<SearchCacheEntry>(makeEntry());
        service = searchServiceSpy();
        service.fetch.mockReturnValue(entrySubject.asObservable());
        service.filter.mockImplementation((e, q) => q ? e.files.filter(f => f.key.includes(q)) : e.files);

        fixture = await openDialog(service, scope, { deleteChanges });
        component = fixture.componentInstance;
    });

    const own = { connectionId: 'c1', rootId: 'b' } as any;
    const fileRow = (id: string): ExplorerItem => ({
        id, parentId: parentOf(id), displayPath: id, name: id.split('/').pop()!, isFolder: false, extension: ''
    });

    /** A delete taking `id` away, as DeleteObjectService publishes it on changes$. */
    function gone(id: string, extra: Partial<ExplorerChange> = {}, storage: any = own): void {
        deleteChanges.next({ storage, parentId: parentOf(id), entryIsFolder: false,
            entry: { row: fileRow(id), gone: true }, ...extra });
    }

    /** Undo, or a delete that failed, putting `id` back. */
    function back(id: string, extra: Partial<ExplorerChange> = {}, storage: any = own): void {
        deleteChanges.next({ storage, parentId: parentOf(id), entryIsFolder: false,
            entry: { row: fileRow(id) }, ...extra });
    }

    it('ignores a delete from another connection', () => {
        gone('a.txt', { deleted: true }, { connectionId: 'c2', rootId: 'b' });

        expect(component.deletedKeys$.value.size).toBe(0);
    });

    // Ids are absolute keys, so a pane on another scope of the bucket names the same object.
    it('hides a result that a pane on another scope of the bucket deleted', () => {
        gone('team/a.txt', { deleted: true }, { connectionId: 'c1', rootId: 'b', rootPrefix: 'team/' });

        expect([...component.deletedKeys$.value]).toEqual(['team/a.txt']);
    });

    it('hides a result as soon as its delete is staged for Undo', () => {
        gone('a.txt', { staged: true });

        expect([...component.deletedKeys$.value]).toEqual(['a.txt']);
    });

    it('brings the result back on Undo', () => {
        gone('a.txt', { staged: true });
        back('a.txt', { staged: true });

        expect(component.deletedKeys$.value.size).toBe(0);
    });

    it('keeps a result hidden when a key of the same name comes back in another connection', () => {
        gone('a.txt', { staged: true });
        back('a.txt', { staged: true }, { connectionId: 'c2', rootId: 'b' });

        expect([...component.deletedKeys$.value]).toEqual(['a.txt']);
    });

    it('brings the result back when the delete failed', () => {
        gone('a.txt', { staged: true });
        back('a.txt');

        expect(component.deletedKeys$.value.size).toBe(0);
    });

    it('hides a result whose delete went straight to the server', () => {
        gone('a.txt', { deleted: true });

        expect([...component.deletedKeys$.value]).toEqual(['a.txt']);
    });

    function closedAfter(changes: () => void): Mock {
        const committed = vi.fn();
        component.deletionsCommitted.subscribe(committed);
        changes();
        component.ngOnChanges({
            visible: { currentValue: false, previousValue: true, firstChange: false, isFirstChange: () => false },
        });
        return committed;
    }

    it('tells the explorer to re-list on close once a delete reached the server', () => {
        const committed = closedAfter(() => {
            gone('a.txt', { staged: true });
            gone('a.txt', { deleted: true });
        });

        expect(committed).toHaveBeenCalledTimes(1);
    });

    // A re-list then would show the file again while its Undo still waits.
    it('does not re-list on close while a delete waits on its Undo', () => {
        expect(closedAfter(() => gone('a.txt', { staged: true }))).not.toHaveBeenCalled();
    });

    it('does not re-list on close after a delete that failed', () => {
        expect(closedAfter(() => {
            gone('a.txt', { staged: true });
            back('a.txt');
        })).not.toHaveBeenCalled();
    });

    it('does not re-list on close after an Undo', () => {
        expect(closedAfter(() => {
            gone('a.txt', { staged: true });
            back('a.txt', { staged: true });
        })).not.toHaveBeenCalled();
    });

    it('on open: input is empty, submittedQuery is null, no fetch yet', () => {
        expect(component.inputValue).toBe('');
        expect(component.submittedQuery$.value).toBeNull();
        expect(service.fetch).not.toHaveBeenCalled();
    });

    it('typing in the input does NOT trigger fetch or filter', () => {
        component.onInputChange('hello');
        expect(component.inputValue).toBe('hello');
        expect(component.submittedQuery$.value).toBeNull();
        expect(service.fetch).not.toHaveBeenCalled();
        expect(service.filter).not.toHaveBeenCalled();
    });

    it('clicking Find triggers fetch and emits the typed value as the submitted query', () => {
        // Subscribe to results$ so the entry$ chain becomes active (mirrors what
        // the template does via `hasSearched$ | async` + `entry$ | async`).
        component.results$.subscribe();
        component.onInputChange('hello');
        component.onFind();
        expect(service.fetch).toHaveBeenCalledWith(scope);
        expect(component.submittedQuery$.value).toBe('hello');
    });

    it('results$ stays empty until Find is clicked', fakeAsync(() => {
        entrySubject.next(makeEntry({ files: [s3obj('a'), s3obj('ab')] }));
        const emissions: S3Object[][] = [];
        component.results$.subscribe(v => emissions.push(v));
        tick();
        // All emissions so far should be empty
        for (const e of emissions) {
            expect(e).toEqual([]);
        }
        component.onInputChange('a');
        component.onFind();
        tick();
        const last = emissions[emissions.length - 1];
        expect(last.length).toBeGreaterThan(0);
    }));

    it('toggling "Entire bucket" without a prior Find does NOT fetch', () => {
        component.onScopeChange(true);
        expect(service.fetch).not.toHaveBeenCalled();
    });

    it('toggling scope after a Find re-fires the search against the new scope', () => {
        component.results$.subscribe();
        component.onInputChange('x');
        component.onFind();
        const before = vi.mocked(service.fetch).mock.calls.length;
        component.onScopeChange(true);
        expect(service.fetch).toHaveBeenCalledWith(expect.objectContaining({ prefix: '' }));
        expect(vi.mocked(service.fetch).mock.calls.length).toBeGreaterThan(before);
    });

    it('toggling scope re-fires the SUBMITTED query, not unsubmitted typed text', () => {
        component.results$.subscribe();
        component.onInputChange('foo');
        component.onFind(); // submitted query = 'foo'
        component.onInputChange('bar'); // user keeps typing but does NOT press Find
        component.onScopeChange(true);
        // The active search must remain the submitted 'foo'. Promoting the
        // un-Find'd 'bar' would violate the "Find is explicit" invariant.
        expect(component.submittedQuery$.value).toBe('foo');
    });

    it('toggling matchFullPath does NOT trigger fetch', () => {
        component.results$.subscribe();
        component.onInputChange('x');
        component.onFind();
        const before = vi.mocked(service.fetch).mock.calls.length;
        component.onMatchFullPathChange(true);
        expect(vi.mocked(service.fetch).mock.calls.length).toBe(before);
    });

    it('toggling wildcards does NOT trigger fetch', () => {
        component.results$.subscribe();
        component.onInputChange('x');
        component.onFind();
        const before = vi.mocked(service.fetch).mock.calls.length;
        component.onWildcardsChange(true);
        expect(vi.mocked(service.fetch).mock.calls.length).toBe(before);
    });

    it('entry$ is multicast: many template subscriptions trigger fetch only once', () => {
        // The template subscribes to the entry stream several times — entry$
        // directly, plus allMatches$ and results$ which each derive from it.
        // Without an explicit multicast, every | async re-runs the cold chain and
        // re-invokes service.fetch, leaning on fetch()'s internal dedup. entry$
        // must be shared so consumer count can never drive extra scans.
        component.onInputChange('x');
        component.onFind();
        const subs = [
            component.entry$.subscribe(),
            component.entry$.subscribe(),
            component.entry$.subscribe(),
            component.allMatches$.subscribe(),
            component.results$.subscribe(),
        ];
        expect(vi.mocked(service.fetch).mock.calls.length).toBe(1);
        subs.forEach(s => s.unsubscribe());
    });

    it('onRefresh re-scans the backend even though entry$ is shared (invalidate + new fetch)', () => {
        // Guard the explicit requirement: sharing entry$ must NOT freeze the
        // stream. Refresh invalidates the cached scan and re-emits the scope, so
        // a fresh fetch (new S3 scan) runs through the shared source.
        component.results$.subscribe();
        component.onInputChange('x');
        component.onFind();
        expect(vi.mocked(service.fetch).mock.calls.length).toBe(1);

        component.onRefresh();

        expect(service.invalidateScope).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'p/' }));
        expect(vi.mocked(service.fetch).mock.calls.length).toBe(2);
    });

    it('row click emits locate exactly once and does NOT close the dialog', () => {
        const locateSpy = vi.spyOn(component.locate, 'emit').mockImplementation(() => undefined);
        const visibleSpy = vi.spyOn(component.visibleChange, 'emit').mockImplementation(() => undefined);
        component.onRowClick(s3obj('a/b.txt'));
        expect(locateSpy).toHaveBeenCalledTimes(1);
        expect(locateSpy).toHaveBeenCalledWith({ bucket: 'b', key: 'a/b.txt' });
        expect(visibleSpy).not.toHaveBeenCalled();
    });

    it('displayedCount resets on Find and on matchOptions change; increments on Load more', () => {
        component.displayedCount$.next(10);
        component.onFind();
        expect(component.displayedCount$.value).toBe(2);
        component.displayedCount$.next(10);
        component.onMatchFullPathChange(true);
        expect(component.displayedCount$.value).toBe(2);
        component.onLoadMore();
        expect(component.displayedCount$.value).toBe(4);
    });

    it('continueScan / stopScan route to the service', () => {
        component.onContinueScan(false);
        expect(service.continueScan).toHaveBeenCalledWith(scope, false);
        component.onContinueScan(true);
        expect(service.continueScan).toHaveBeenCalledWith(scope, true);
        component.onStopScan();
        expect(service.stopScan).toHaveBeenCalledWith(scope);
    });

    it('reopening the dialog resets input + submittedQuery + match options', () => {
        component.onInputChange('keep me?');
        component.onFind();
        component.onMatchFullPathChange(true);

        // Simulate close then reopen
        component.visible = false;
        component.ngOnChanges({
            visible: { currentValue: false, previousValue: true, firstChange: false, isFirstChange: () => false },
        });
        component.visible = true;
        component.ngOnChanges({
            visible: { currentValue: true, previousValue: false, firstChange: false, isFirstChange: () => false },
        });

        expect(component.inputValue).toBe('');
        expect(component.submittedQuery$.value).toBeNull();
        expect(component.matchOptions$.value).toEqual({ matchFullPath: false, wildcards: false });
    });

    it('does not hide for an overlay already open before the dialog opened (only search-launched overlays hide it)', () => {
        const overlay = TestBed.inject(ActionOverlayService);
        // Close the dialog (beforeEach opened it).
        component.visible = false;
        component.ngOnChanges({
            visible: { currentValue: false, previousValue: true, firstChange: false, isFirstChange: () => false },
        });
        // An explorer-launched (non-modal) overlay is already open.
        overlay.markOpen();
        // User opens search.
        component.visible = true;
        component.ngOnChanges({
            visible: { currentValue: true, previousValue: false, firstChange: false, isFirstChange: () => false },
        });
        // Search must NOT be suppressed by the pre-existing, unrelated overlay.
        expect(component.hiddenForAction).toBe(false);
        // A search-launched overlay opening DOES hide the dialog…
        overlay.markOpen();
        expect(component.hiddenForAction).toBe(true);
        // …and closing it restores the dialog.
        overlay.markClosed();
        expect(component.hiddenForAction).toBe(false);
        overlay.markClosed(); // clean up the pre-existing overlay
    });

    it('keeps the dialog DOM mounted across an action-hide cycle (visibility toggles via CSS, not via PrimeNG unmount)', () => {
        // Regression for the e2e flake in bucket-search.spec.ts —
        // "deleting a result removes its row, and closing reloads the tree without it".
        //
        // Previous shape: `[visible]="visible && !hiddenForAction"` flipped the
        // p-dialog input every time an action overlay opened, which ran
        // PrimeNG's full open/close lifecycle (animations + escape-listener
        // bindings + modality teardown + onContainerDestroy). Each cycle was
        // a chance for the `(visibleChange)` guard to race and leak a `false`
        // through to the parent, permanently closing the search dialog.
        //
        // Contract under the new shape: the dialog stays mounted across the
        // cycle. The `[data-testid="search-dialog"]` element MUST remain in the
        // DOM the whole time; only its visibility flips via CSS.
        const overlay = TestBed.inject(ActionOverlayService);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('[data-testid="search-dialog"]'), 'dialog body present before action-hide').not.toBeNull();

        overlay.markOpen();
        fixture.detectChanges();
        expect(component.hiddenForAction).toBe(true);
        expect(host.querySelector('[data-testid="search-dialog"]'), 'dialog body must remain mounted while action overlay is open').not.toBeNull();

        overlay.markClosed();
        fixture.detectChanges();
        expect(component.hiddenForAction).toBe(false);
        expect(host.querySelector('[data-testid="search-dialog"]'), 'dialog body still present after action-hide ends').not.toBeNull();
    });

    it('never forwards a visibleChange.emit during an action-hide / restore cycle', () => {
        // Companion to the mount-stability test: even if PrimeNG ever did emit
        // a (visibleChange)(false) under racy timing, the component must not
        // propagate it to the parent during an action-hide cycle. The current
        // architecture removes the source entirely (p-dialog never closes here),
        // and this test pins the contract end-to-end.
        const overlay = TestBed.inject(ActionOverlayService);
        const visibleSpy = vi.spyOn(component.visibleChange, 'emit').mockImplementation(() => undefined);

        overlay.markOpen();
        fixture.detectChanges();
        overlay.markClosed();
        fixture.detectChanges();

        expect(visibleSpy).not.toHaveBeenCalled();
    });

    it('drops a stray visibleChange(false) emitted by p-dialog while an action overlay is hiding it (escape-key safety)', () => {
        // PrimeNG 17.18 p-dialog's bindDocumentEscapeListener (primeng-dialog.mjs:710-716)
        // calls this.close(event) — and therefore visibleChange.emit(false) — unconditionally
        // for any visible dialog on every Escape keydown. It binds the listener once at
        // open time (bindGlobalListeners, line 658) and does NOT re-read closeOnEscape at
        // runtime, so toggling [closeOnEscape] on an already-open dialog has no effect.
        //
        // With the new architecture (`[visible]="visible"` stays truthful during action-hide,
        // mask hidden via CSS), the search dialog's escape listener stays bound while a
        // confirm or non-modal viewer is in front of it. Pressing Escape to dismiss the
        // foreground overlay therefore also fires the search dialog's escape handler →
        // visibleChange(false). The guard below catches this and prevents the search dialog
        // from being closed permanently as a side effect of a foreground escape.
        const overlay = TestBed.inject(ActionOverlayService);
        const visibleSpy = vi.spyOn(component.visibleChange, 'emit').mockImplementation(() => undefined);

        overlay.markOpen();
        fixture.detectChanges();
        expect(component.hiddenForAction).toBe(true);

        // Simulate PrimeNG's per-dialog escape handler firing close() on our
        // background search dialog while the foreground overlay is still up.
        component.onDialogVisibleChange(false);

        expect(visibleSpy).not.toHaveBeenCalled();

        // After the foreground overlay closes, the dialog stays open as intended.
        overlay.markClosed();
        fixture.detectChanges();
        expect(component.hiddenForAction).toBe(false);
    });

    it('hasSearched$ is false before Find and true after Find', () => new Promise<void>(resolve => {
        const emissions: boolean[] = [];
        component.hasSearched$.subscribe(v => emissions.push(v));
        component.onFind();
        setTimeout(() => {
            expect(emissions[0]).toBe(false);
            expect(emissions[emissions.length - 1]).toBe(true);
            resolve();
        }, 0);
    }));

    it('updateLayout: switches itemSize when viewport crosses the mobile breakpoint', () => {
        // vi.stubGlobal is undone after the test (unstubGlobals), so no later spec reads this width.
        // Prime the component into desktop state regardless of the headless viewport.
        vi.stubGlobal('innerWidth', 1024);
        component.onWindowResize();
        return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
            .then(() => {
            expect(component.isMobile).toBe(false);
            expect(component.itemSize).toBe(34);

            vi.stubGlobal('innerWidth', 500);
            component.onWindowResize();
            return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        })
            .then(() => {
            expect(component.isMobile).toBe(true);
            expect(component.itemSize).toBe(64);

            vi.stubGlobal('innerWidth', 1024);
            component.onWindowResize();
            return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        })
            .then(() => {
            expect(component.isMobile).toBe(false);
            expect(component.itemSize).toBe(34);
        });
    });

    it('removes a deleted key from results$', fakeAsync(() => {
        // Arrange: seed some files into the entry so filter() returns them.
        const files = [
            s3obj('invoices/2026/Q1/invoice-01.pdf'),
            s3obj('invoices/2026/Q1/invoice-02.pdf'),
        ];
        entrySubject.next(makeEntry({ files, status: 'complete' }));
        // Activate the pipeline (hasSearched must be true).
        component.results$.subscribe();
        component.onInputChange('inv');
        component.onFind();
        tick();

        // Act: report that one key was deleted.
        gone('invoices/2026/Q1/invoice-01.pdf', { deleted: true });
        tick();

        // Assert: results$ no longer contains the deleted key.
        let rows: S3Object[] = [];
        component.results$.subscribe(r => rows = r);
        tick();
        expect(rows.find(o => o.key === 'invoices/2026/Q1/invoice-01.pdf')).toBeUndefined();
        expect(rows.find(o => o.key === 'invoices/2026/Q1/invoice-02.pdf')).toBeDefined();
    }));

    it('excludes Create folder, Upload and Rename from result kebab menus', () => {
        const events: any[] = [];
        component.itemMenuRequests.subscribe(e => events.push(e));

        component.onRowKebab(new MouseEvent('click'), s3obj('p/x.txt'));

        expect(events.length).toBe(1);
        expect(events[0].excludeActions).toEqual(['createFolder', 'upload', 'rename']);
    });

    it('carries a result row permission onto the item it hands the action layer', () => {
        const events: any[] = [];
        component.itemMenuRequests.subscribe(e => events.push(e));

        component.onRowKebab(new MouseEvent('click'), { ...s3obj('p/x.txt'), permission: 'READ' });

        expect(events[0].item.permission).toBe('READ');
    });

    // ── presentation assertions migrated from the e2e bucket-search spec ────────
    // These render outside the cdk-virtual-scroll viewport (option labels, the
    // meta row, the load-more bar), so TestBed renders them without a sized
    // viewport. Row-level presentation (cursor, rendered date, mobile row
    // structure) stays in e2e because it needs a rendered virtual-scroll row.

    it('option labels read "Full path" and "Wildcards" (not the old verbose copy)', () => {
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const full = host.querySelector('label[for="search-match-full-path"]');
        const wild = host.querySelector('label[for="search-wildcards"]');
        expect(full?.textContent?.trim()).toBe('Full path');
        expect(wild?.textContent?.trim()).toBe('Wildcards');
        const dialogText = host.querySelector('[data-testid="search-dialog"]')?.textContent ?? '';
        expect(dialogText).not.toContain('Match full path');
        expect(dialogText).not.toContain('Treat * and ? as wildcards');
    });

    it('meta-status reports keys, never requests, when scan is complete', fakeAsync(() => {
        entrySubject.next(makeEntry({ files: [s3obj('a.txt')], status: 'complete', scannedCount: 1234 }));
        component.results$.subscribe();
        component.onInputChange('');
        component.onFind();
        tick();
        fixture.detectChanges();
        const meta = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="search-meta"] .meta-status');
        expect(meta?.textContent).toContain('keys');
        expect(meta?.textContent).not.toContain('requests');
    }));

    it('load-more bar uses the compact comma-grouped "N of N,NNN matches" format', fakeAsync(() => {
        const files = Array.from({ length: 1234 }, (_, i) => s3obj(`logs/log-${i}.log`));
        entrySubject.next(makeEntry({ files, status: 'complete', scannedCount: 1234 }));
        component.results$.subscribe();
        component.onInputChange(''); // falsy query → filter returns all 1234
        component.onFind();
        tick();
        fixture.detectChanges();
        const bar = (fixture.nativeElement as HTMLElement).querySelector('.load-more-row span');
        // displayedCount = MAX_DISPLAYED_MATCHES (2); total = 1234 → comma grouped.
        expect(bar?.textContent?.trim()).toMatch(/^2 of 1,234 matches$/);
    }));

    it('load-more button is rendered outlined (secondary affordance)', fakeAsync(() => {
        const files = Array.from({ length: 1234 }, (_, i) => s3obj(`logs/log-${i}.log`));
        entrySubject.next(makeEntry({ files, status: 'complete', scannedCount: 1234 }));
        component.results$.subscribe();
        component.onInputChange('');
        component.onFind();
        tick();
        fixture.detectChanges();
        const btn = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="search-load-more"] button');
        expect(btn?.className).toContain('p-button-outlined');
    }));

    // A continuation token — the only thing that produces 'paused-cost' — is only
    // ever emitted by the extension path, so a connection-type check could only
    // restate the status.
    it('gates the cost banner on status alone', fakeAsync(() => {
        component.results$.subscribe();
        component.onInputChange('');
        component.onFind();

        entrySubject.next(makeEntry({ status: 'paused-cost', scannedCount: 1000, pageCount: 1 }));
        tick();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="search-cost-banner"]'), 'paused-cost must show the banner').toBeTruthy();

        entrySubject.next(makeEntry({ status: 'scanning', scannedCount: 1000, pageCount: 1 }));
        tick();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="search-cost-banner"]'), 'a non-paused status must hide the banner').toBeFalsy();
    }));
});

// strictTemplates is off, so none of these bindings fails to compile if the scope
// prefix changes key space — they just silently stop matching.
describe('BucketSearchDialogComponent scope pills on a scoped connection', () => {
    let fixture: ComponentFixture<BucketSearchDialogComponent>;
    let component: BucketSearchDialogComponent;

    const scopedSd = { connectionId: 'c1', rootId: 'b', rootPrefix: 'team/docs/' } as any;

    beforeEach(async () => {
        const service = searchServiceSpy();
        service.fetch.mockReturnValue(new BehaviorSubject(makeEntry({ scopeKey: 'k', status: 'complete' })).asObservable());
        service.filter.mockReturnValue([]);

        fixture = await openDialog(service, { storageDescriptor: scopedSd, prefix: 'team/docs/reports/' });
        component = fixture.componentInstance;
    });

    it('shows the folder chip relative, not absolute', () => {
        const chip = fixture.nativeElement.querySelector('[data-testid="search-scope-current"]');

        expect(chip).toBeTruthy();
        expect(chip.textContent.trim()).toBe('reports/');
        expect(chip.textContent).not.toContain('team/docs/');
    });

    it('marks "Entire bucket" active when the scope is the connection root', () => {
        component.onScopeChange(true);
        fixture.detectChanges();

        const entire = fixture.nativeElement.querySelector('[data-testid="search-scope-entire"]');
        expect(entire.classList).toContain('active');
    });
});

// The dialog as a user meets it: the real filter, the theme, real DOM events and the
// browser's viewport. These were e2e tests; nothing in them needs a bucket.
describe('BucketSearchDialogComponent in the page', () => {
    let fixture: ComponentFixture<BucketSearchDialogComponent>;
    let service: MockedObject<BucketSearchService>;

    const KEYS = [
        'invoices/2026/Q1/invoice-01.pdf',
        'invoices/2026/Q1/invoice-02.pdf',
        'invoices/templates/invoice-template.docx',
        'reports/2026/report-q1.pdf',
        'reports/2026/report-q2.pdf',
        'media/',
        'media/clip.mp4',
        'readme.txt',
    ];
    const NOW = new Date().toISOString();
    const sd = { connectionId: 'c1', rootId: 'b' } as any;

    async function open(prefix = ''): Promise<void> {
        service = searchServiceSpy();
        service.fetch.mockReturnValue(new BehaviorSubject(makeEntry({
            scopeKey: 'k', status: 'complete', scannedCount: KEYS.length, pageCount: 1,
            files: KEYS.map(key => ({ bucket: 'b', key, size: 1024, lastModified: NOW } as S3Object)),
        })).asObservable());
        // The real matching, so a toggle's wiring is read through what it changes on screen.
        const real = Object.create(BucketSearchService.prototype) as BucketSearchService;
        service.filter.mockImplementation((e, q, o) => real.filter(e, q, o));

        fixture = await openDialog(service, { storageDescriptor: sd, prefix },
            { maxMatches: 100, providers: [providePrimeNG(primeNgConfig)] });
        await settle();
    }

    async function settle(): Promise<void> {
        fixture.detectChanges();
        await fixture.whenStable();
        await new Promise(r => requestAnimationFrame(() => r(undefined)));
        fixture.detectChanges();
    }

    const q = (selector: string): HTMLElement | null => document.querySelector(selector);
    const testId = (id: string): HTMLElement | null => q(`[data-testid="${id}"]`);
    const row = (key: string): HTMLElement | null => testId(`search-result-row-${encodeURIComponent(key)}`);
    const input = (): HTMLInputElement => q('#search-input') as HTMLInputElement;

    function type(value: string): void {
        input().value = value;
        input().dispatchEvent(new Event('input'));
    }

    async function submit(): Promise<void> {
        (q('[data-testid="search-find"] button') as HTMLButtonElement).click();
        await settle();
    }

    async function find(value: string): Promise<void> {
        type(value);
        await submit();
    }

    // Wide unless a test says otherwise, so a test run alone gets the layout it reads.
    beforeEach(async () => {
        await page.viewport(1280, 800);
    });

    it('opens empty: the prompt, no results and no fetch', async () => {
        await open();

        expect(testId('search-empty-prompt')).toBeTruthy();
        expect(testId('search-results-table')).toBeNull();
        expect(testId('search-meta')).toBeNull();
        expect(service.fetch).not.toHaveBeenCalled();
    });

    it('typing alone shows nothing, and Find and Enter both submit', async () => {
        await open();
        type('invoice');
        await settle();

        expect.soft(testId('search-empty-prompt')).toBeTruthy();
        expect.soft(testId('search-results-table')).toBeNull();

        await submit();
        expect.soft(testId('search-empty-prompt')).toBeNull();
        expect.soft(row('invoices/2026/Q1/invoice-01.pdf')).toBeTruthy();
        expect.soft(row('reports/2026/report-q1.pdf')).toBeNull();

        // A cleared box and a new query, so a stale result cannot pass for a fresh one.
        type('report-q1');
        input().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
        await settle();
        expect.soft(row('reports/2026/report-q1.pdf')).toBeTruthy();
        expect.soft(row('invoices/2026/Q1/invoice-01.pdf')).toBeNull();
    });

    it('the Full path label widens the match to folder names', async () => {
        await open();
        await find('templates');
        expect(row('invoices/templates/invoice-template.docx')).toBeNull();

        (q('label[for="search-match-full-path"]') as HTMLElement).click();
        await settle();

        expect(row('invoices/templates/invoice-template.docx')).toBeTruthy();
    });

    it('the Wildcards label matches a glob', async () => {
        await open();
        (q('label[for="search-wildcards"]') as HTMLElement).click();
        await settle();
        await find('invoice-*.pdf');

        expect.soft(row('invoices/2026/Q1/invoice-01.pdf')).toBeTruthy();
        expect.soft(row('invoices/2026/Q1/invoice-02.pdf')).toBeTruthy();
        expect.soft(row('invoices/templates/invoice-template.docx')).toBeNull();
    });

    // The zero-match query runs after one that matched, so the grid is shown to go,
    // not merely never built.
    it('skips folder markers, and a query with no match replaces the grid with its own card', async () => {
        await open();
        await find('clip');
        expect.soft(row('media/clip.mp4')).toBeTruthy();
        expect.soft(row('media/')).toBeNull();

        await find('zzzzz-no-match-zzzzz');

        expect.soft(testId('search-no-matches')).toBeTruthy();
        expect.soft(testId('search-no-matches')?.textContent).toContain('zzzzz-no-match-zzzzz');
        expect.soft(q('.results-header')).toBeNull();
        expect.soft(q('cdk-virtual-scroll-viewport')).toBeNull();
    });

    it('a result row reads as clickable, hoverable and date-formatted', async () => {
        await open();
        await find('invoice');
        const r = row('invoices/2026/Q1/invoice-01.pdf')!;

        expect.soft(getComputedStyle(r).cursor).toBe('pointer');
        // The lists' one date format: compact in the cell, the full timestamp with the year in its tooltip.
        const modified = r.querySelector('.col-modified') as HTMLElement;
        expect.soft(modified.textContent!.trim()).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}/);
        expect.soft(modified.getAttribute('title')).toContain(String(new Date().getFullYear()));

        await userEvent.unhover(r);
        const before = getComputedStyle(r).backgroundColor;
        await userEvent.hover(r);
        expect.soft(getComputedStyle(r).backgroundColor).not.toBe(before);
    });

    it('from the toolbar, offers the "Entire bucket" pill alone', async () => {
        await open();

        expect(testId('search-scope-entire')).toBeTruthy();
        expect(testId('search-scope-entire')!.classList).toContain('active');
        expect(testId('search-scope-current')).toBeNull();
        expect(testId('search-scope-value')).toBeNull();
    });

    it('from a folder, offers the folder and the entire bucket, each with its icon', async () => {
        await open('invoices/');

        expect.soft(testId('search-scope-current')?.textContent).toContain('invoices/');
        expect.soft(testId('search-scope-current')?.querySelector('[data-testid="folder-icon"]')).toBeTruthy();
        expect.soft(testId('search-scope-entire')?.querySelector('[data-testid="bucket-icon"]')).toBeTruthy();
        expect.soft(testId('search-scope-value')).toBeNull();
    });

    // Opens at a phone's width, then widens: the layout is set once in the constructor
    // and again on resize, and a test that only shrinks leaves the constructor uncovered.
    it('swaps the row layout across the mobile breakpoint', async () => {
        // Let the resize event of that change pass before the dialog exists, so only its
        // constructor can have laid it out for a phone. A frame's resize steps run before
        // its animation-frame callbacks, so one frame after the width lands the event is out.
        await page.viewport(500, 850);
        try {
            await expect.poll(() => window.innerWidth).toBe(500);
            await new Promise(resolve => requestAnimationFrame(resolve));
            await open();
            await find('invoice');
            const r = row('invoices/2026/Q1/invoice-01.pdf')!;

            expect.soft(r.querySelector('.row-top')).toBeTruthy();
            expect.soft(r.querySelector('.path-cell-mobile')).toBeTruthy();
            expect.soft(q('.results-header')).toBeNull();
            expect.soft(r.getBoundingClientRect().height).toBeGreaterThan(50);
        } finally {
            await page.viewport(1280, 800);
        }
        window.dispatchEvent(new Event('resize'));
        await settle();

        const wide = row('invoices/2026/Q1/invoice-01.pdf')!;
        expect.soft(wide.querySelector('.col-modified')).toBeTruthy();
        expect.soft(wide.querySelector('.path-cell-mobile')).toBeNull();
        expect.soft(q('.results-header')).toBeTruthy();
    });

    it('fits a small result set on the screen, and shows Refresh only once a search has run', async () => {
        await open();
        expect.soft(testId('search-refresh')).toBeNull();

        await find('invoice');
        expect(row('invoices/2026/Q1/invoice-01.pdf')).toBeTruthy();
        // The table is a fixed 50vh (400px here), so three rows leave the dialog well short of
        // the screen: the bound the e2e test held it to, and one a dialog grown to its max fails.
        const dialog = (q('.p-dialog') as HTMLElement).getBoundingClientRect();
        expect.soft(dialog.height).toBeLessThan(600);
        expect.soft(dialog.bottom).toBeLessThanOrEqual(window.innerHeight);

        const refresh = q('[data-testid="search-refresh"] button') as HTMLElement;
        expect(refresh).toBeTruthy();
        // PrimeNG paints the inner <button>: Find is solid, Refresh (text) transparent.
        const findBg = getComputedStyle(q('[data-testid="search-find"] button')!).backgroundColor;
        const refreshBg = getComputedStyle(refresh).backgroundColor;
        expect.soft(findBg).not.toBe(refreshBg);
        expect.soft(refreshBg).toMatch(/rgba\(0,\s*0,\s*0,\s*0\)|transparent/);
    });
});
