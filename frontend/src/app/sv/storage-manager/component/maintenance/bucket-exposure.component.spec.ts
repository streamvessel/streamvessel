import type { MockedObject } from 'vitest';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of, Subject } from 'rxjs';
import { TagModule } from 'primeng/tag';
import { ButtonModule } from 'primeng/button';
import { MessageModule } from 'primeng/message';
import { BucketExposureComponent, noteFor, reasonText, verdictLabel, verdictSeverity } from './bucket-exposure.component';
import { SvModule } from '../../../sv.module';
import { ExposureReport, MaintenanceService } from '../../service/maintenance.service';
import { ExposureSummary, MaintenanceResultStore } from '../../service/maintenance-result.store';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { spyObj } from '../../../../../testing/spy-obj';

const NOW = Date.parse('2026-09-20T12:00:00Z');

const cloud: S3Connection = {
    connectionId: 'c1', connectionName: 'Prod', accessKey: '', secretKey: '',
    serviceEndpoint: 'https://s3.example.com', type: ConnectionTypeEnum.cloud, owned: true,
};
const other: S3Connection = { ...cloud, connectionId: 'c2', connectionName: 'Backups' };

function report(connectionId: string, buckets: BucketExposure[]): ExposureReport {
    return { connectionId, checkedAt: new Date(NOW).toISOString(), buckets };
}

function failedReport(connectionId: string, kind: 'endpoint' | 'buckets', message: string): ExposureReport {
    return { connectionId, checkedAt: '', buckets: [], failure: { kind, message } };
}

describe('BucketExposureComponent', () => {
    let fixture: ComponentFixture<BucketExposureComponent>;
    let component: BucketExposureComponent;
    let maintenance: MockedObject<MaintenanceService>;
    let store: MaintenanceResultStore;

    const card = () => fixture.nativeElement.querySelector('[data-testid="maintenance-exposure"]');
    const rows = (): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="maintenance-exposure-row"]'));
    const checkButton = (): HTMLButtonElement => fixture.nativeElement.querySelector('[data-testid="maintenance-exposure-check"]');
    const text = (testId: string) => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim();
    /** The rendered text with runs of whitespace collapsed to one space. Angular leaves the
     *  template's own newlines and indentation between adjacent interpolations, so this is what
     *  lets a rendered sentence be asserted *whole* — and whole is the point: `.toContain` is
     *  blind to clause order, which is exactly how the capped run's disclosure came to sit
     *  between "can be read by anyone" and the colon-introduced list of the buckets that
     *  sentence names, with every assertion here still green. */
    const normalized = (testId: string) => text(testId)?.replace(/\s+/g, ' ');

    beforeEach(async () => {
        maintenance = spyObj<MaintenanceService>('MaintenanceService', ['checkExposure']);
        store = new MaintenanceResultStore(new FakeKeyValueStorage());
        await TestBed.configureTestingModule({
            declarations: [BucketExposureComponent],
            imports: [TagModule, ButtonModule, MessageModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: MaintenanceService, useValue: maintenance },
                { provide: MaintenanceResultStore, useValue: store },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(BucketExposureComponent);
        component = fixture.componentInstance;
    });

    it('renders nothing without a selected connection', () => {
        fixture.detectChanges();

        expect(card()).toBeNull();
        expect(maintenance.checkExposure).not.toHaveBeenCalled();
    });

    it('reads the stored summary when a connection is selected, and probes nothing', fakeAsync(() => {
        void store.setExposure('c1', {
            checkedAt: new Date(NOW - 3600_000).toISOString(),
            publicBuckets: ['media'], checked: 4, unknown: 1,
        });
        tick();

        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();
        tick();
        fixture.detectChanges();

        expect(maintenance.checkExposure).not.toHaveBeenCalled();
        expect(card()).not.toBeNull();
        expect(text('maintenance-exposure-summary')).toContain('1 of 5 buckets can be read by anyone');
        expect(text('maintenance-exposure-summary')).toContain('media');
        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-exposure-stored-age"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-exposure-empty"]')).toBeNull();
    }));

    it('says a bucket the last check never reached is not checked, never the connection-wide result', fakeAsync(() => {
        void store.setExposure('c1', {
            checkedAt: new Date(NOW - 3600_000).toISOString(),
            publicBuckets: [], checked: 3, unknown: 0, verdicts: { a: 'private', b: 'private', c: 'private' },
        } as ExposureSummary);
        tick();

        fixture.componentRef.setInput('connection', cloud);
        fixture.componentRef.setInput('bucket', 'brand-new');
        fixture.detectChanges();
        tick();
        fixture.detectChanges();

        expect(text('maintenance-exposure-not-reached')).toContain('the last check did not include this bucket');
        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-exposure-summary"]')).toBeNull();
    }));

    it('shows a clear empty state when nothing has ever been checked', fakeAsync(() => {
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();
        tick();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-exposure-empty"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-exposure-summary"]')).toBeNull();
    }));

    it('Check exposure asks for every bucket, no limit, and says it is the page', () => {
        maintenance.checkExposure.mockReturnValue(new Subject());
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();

        checkButton().click();

        expect(maintenance.checkExposure).toHaveBeenCalledWith(cloud, { trigger: 'page' });
    });

    it('disables the button and shows progress while a run is in flight', () => {
        const subject = new Subject<ExposureReport>();
        maintenance.checkExposure.mockReturnValue(subject);
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();

        checkButton().click();
        fixture.detectChanges();

        expect(checkButton().disabled).toBe(true);
        expect(component.checking).toBe(true);

        subject.next(report('c1', []));
        fixture.detectChanges();

        expect(checkButton().disabled).toBe(false);
        expect(component.checking).toBe(false);
    });

    it('lets a later connection choice supersede a running check', () => {
        const subjectA = new Subject<ExposureReport>();
        const subjectB = new Subject<ExposureReport>();
        maintenance.checkExposure.mockReturnValueOnce(subjectA).mockReturnValueOnce(subjectB);
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();
        component.check();

        fixture.componentRef.setInput('connection', other);
        fixture.detectChanges();
        component.check();

        expect(subjectA.observed).toBe(false);

        // The superseded check answers late: its report belongs to no one now.
        subjectA.next(report('c1', [{ bucket: 'media', listing: 'public', objects: 'public', checkedAt: '' }]));
        expect(component.report).toBeNull();

        subjectB.next(report('c2', [{ bucket: 'archive', listing: 'private', objects: 'private', checkedAt: '' }]));
        fixture.detectChanges();

        expect(component.report?.connectionId).toBe('c2');
        expect(rows().length).toBe(1);
    });

    it('lets a later connection choice supersede a slow stored-summary read', fakeAsync(() => {
        let resolveA: (summary: ExposureSummary | undefined) => void = () => { };
        let resolveB: (summary: ExposureSummary | undefined) => void = () => { };
        const promiseA = new Promise<ExposureSummary | undefined>(resolve => { resolveA = resolve; });
        const promiseB = new Promise<ExposureSummary | undefined>(resolve => { resolveB = resolve; });
        vi.spyOn(store, 'getExposure').mockReturnValueOnce(promiseA).mockReturnValueOnce(promiseB);

        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();

        fixture.componentRef.setInput('connection', other);
        fixture.detectChanges();

        // B answers first, and is on screen under its own connection.
        resolveB({ checkedAt: new Date(NOW).toISOString(), publicBuckets: ['b-bucket'], checked: 1, unknown: 0 });
        tick();
        fixture.detectChanges();

        expect(component.summary?.publicBuckets).toEqual(['b-bucket']);

        // A's slow read answers late, after the user has already moved on to B: it must not
        // land under B's connection.
        resolveA({ checkedAt: new Date(NOW).toISOString(), publicBuckets: ['a-bucket'], checked: 1, unknown: 0 });
        tick();
        fixture.detectChanges();

        expect(component.summary?.publicBuckets).toEqual(['b-bucket']);
        expect(text('maintenance-exposure-summary')).toContain('b-bucket');
        expect(text('maintenance-exposure-summary')).not.toContain('a-bucket');
    }));

    it('shows only the reading `bucket` names, from a live run or from the store', fakeAsync(() => {
        void store.setExposure('c1', {
            checkedAt: '2026-09-20T00:00:00Z', publicBuckets: ['a-bucket'], checked: 2, unknown: 0,
            verdicts: { 'a-bucket': 'public', 'b-bucket': 'private' },
        });
        tick();
        fixture.componentRef.setInput('connection', cloud);
        fixture.componentRef.setInput('bucket', 'b-bucket');
        fixture.detectChanges();
        tick();
        fixture.detectChanges();

        expect(text('maintenance-exposure-stored')).toContain('Only your keys');
        expect(text('maintenance-exposure-summary')).toBeUndefined();

        maintenance.checkExposure.mockReturnValue(of(report('c1', [
            { bucket: 'a-bucket', listing: 'public', objects: 'public', checkedAt: '' },
            { bucket: 'b-bucket', listing: 'private', objects: 'private', checkedAt: '' },
        ])));
        component.check();
        fixture.detectChanges();

        expect(rows().map(row => row.getAttribute('data-bucket'))).toEqual(['b-bucket']);
        expect(text('maintenance-exposure-stored')).toBeUndefined();
    }));

    it('renders one row per bucket, both readings as tags, the reason, and the probed key', () => {
        const buckets: BucketExposure[] = [
            { bucket: 'public-bucket', listing: 'public', objects: 'private', probedKey: 'probe.txt', checkedAt: '' },
            { bucket: 'private-bucket', listing: 'private', objects: 'private', checkedAt: '' },
            {
                bucket: 'blocked-bucket', listing: 'unknown', objects: 'unknown',
                listingReason: 'blocked', objectsReason: 'timeout', checkedAt: '',
            },
        ];
        maintenance.checkExposure.mockReturnValue(of(report('c1', buckets)));
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();

        component.check();
        fixture.detectChanges();

        const rendered = rows();
        expect(rendered.length).toBe(3);
        const cellsOf = (row: HTMLElement) => ({
            listing: row.querySelector('[data-testid="maintenance-exposure-listing"]').textContent.trim(),
            objects: row.querySelector('[data-testid="maintenance-exposure-objects"]').textContent.trim(),
            note: row.querySelector('[data-testid="maintenance-exposure-note"]').textContent.trim(),
            key: row.querySelector('[data-testid="maintenance-exposure-key"]').textContent.trim(),
        });

        expect(cellsOf(rendered[0])).toEqual({ listing: 'Anyone can read', objects: 'Only your keys', note: '', key: 'probe.txt' });
        expect(cellsOf(rendered[1])).toEqual({ listing: 'Only your keys', objects: 'Only your keys', note: '', key: '' });
        expect(cellsOf(rendered[2])).toEqual({
            listing: 'Could not check', objects: 'Could not check',
            note: 'The browser would not let us ask; No answer in 5 seconds', key: '',
        });
    });

    it('renders an honest message for an endpoint failure, covering both readings a 404 can mean', () => {
        maintenance.checkExposure.mockReturnValue(of(failedReport('c1', 'endpoint', 'no handler')));
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();

        component.check();
        fixture.detectChanges();

        expect(text('maintenance-exposure-failure'))
            .toContain('This connection could not be checked. It may be gone, not yours, or not available yet.');
        expect(rows().length).toBe(0);
    });

    it('stops updating once the component is destroyed, even if a run answers late', () => {
        const subject = new Subject<ExposureReport>();
        maintenance.checkExposure.mockReturnValue(subject);
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();

        component.check();
        fixture.destroy();

        expect(subject.observed).toBe(false);

        subject.next(report('c1', [{ bucket: 'media', listing: 'public', objects: 'public', checkedAt: '' }]));

        expect(component.report).toBeNull();
        expect(component.checking).toBe(true);
    });

    it('renders the bucket-listing failure', () => {
        maintenance.checkExposure.mockReturnValue(of(failedReport('c1', 'buckets', 'Timed out')));
        fixture.componentRef.setInput('connection', cloud);
        fixture.detectChanges();

        component.check();
        fixture.detectChanges();

        const failure = text('maintenance-exposure-failure');
        expect(failure).toContain("Could not list this connection's buckets.");
        expect(failure).toContain('Timed out');
    });

    // §11's exact wording, verbatim.
    it('uses the spec\'s exact copy for each verdict', () => {
        expect(verdictLabel('public')).toBe('Anyone can read');
        expect(verdictSeverity('public')).toBe('warn');
        expect(verdictLabel('private')).toBe('Only your keys');
        expect(verdictSeverity('private')).toBe('success');
        expect(verdictLabel('unknown')).toBe('Could not check');
        expect(verdictSeverity('unknown')).toBe('secondary');
    });

    it('uses the spec\'s exact copy for each unknown reason', () => {
        expect(reasonText('blocked')).toBe('The browser would not let us ask');
        expect(reasonText('timeout')).toBe('No answer in 5 seconds');
        expect(reasonText('network')).toBe('The host did not answer');
        expect(reasonText('empty')).toBe('Nothing in the bucket to check');
        expect(reasonText('unsupported')).toBe('This build cannot check this bucket');
        expect(reasonText('unaddressable')).toBe('Could not tell where to ask');
        expect(reasonText('inconclusive')).toBe('Something answered, but not this bucket');
    });

    it('never repeats a reason both readings share', () => {
        const bucket: BucketExposure = {
            bucket: 'b', listing: 'unknown', objects: 'unknown',
            listingReason: 'network', objectsReason: 'network', checkedAt: '',
        };

        expect(noteFor(bucket)).toBe('The host did not answer');
    });

    describe('the rendered public sentence', () => {
        const storeSummary = (over: {
            publicBuckets: string[];
            checked: number;
            unknown: number;
            ofBuckets?: number;
        }) => store.setExposure('c1', { checkedAt: new Date(NOW).toISOString(), ...over });

        it('reports a clean, fully-checked run', fakeAsync(() => {
            void storeSummary({ publicBuckets: ['media'], checked: 5, unknown: 0 });
            tick();

            fixture.componentRef.setInput('connection', cloud);
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            expect(normalized('maintenance-exposure-summary'))
                .toBe('1 of 5 buckets can be read by anyone: media.');
        }));

        it('reports a partially-unknown run', fakeAsync(() => {
            void storeSummary({ publicBuckets: ['media'], checked: 9, unknown: 3 });
            tick();

            fixture.componentRef.setInput('connection', cloud);
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            expect(normalized('maintenance-exposure-summary'))
                .toBe('1 of 12 buckets can be read by anyone, 3 could not be checked: media.');
        }));

        // Round 3: a capped run must disclose its scope explicitly rather than either lying
        // (round 2's bug — "1 of 312" as a bare denominator) or staying silent about it.
        // Round 4: and that disclosure must come *after* the bucket names, as its own sentence.
        // While it trailed `publicMessage` as a clause, this paragraph rendered "1 of 25 buckets
        // can be read by anyone; only 25 of 312 buckets were checked: media." — the colon
        // attaching the public buckets to the cap clause, so the names read as what the run
        // checked. Every `.toContain` assertion this test used to make passed on that string,
        // which is why it is asserted whole now.
        it('discloses a capped run\'s scope after the buckets it names, as its own sentence', fakeAsync(() => {
            void storeSummary({ publicBuckets: ['media'], checked: 25, unknown: 0, ofBuckets: 312 });
            tick();

            fixture.componentRef.setInput('connection', cloud);
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            expect(normalized('maintenance-exposure-summary'))
                .toBe('1 of 25 buckets can be read by anyone: media.'
                + ' The connection has 312 buckets; the rest were not checked.');
        }));
    });

    describe('the rendered zero-public sentence', () => {
        const storeSummary = (over: {
            checked: number;
            unknown: number;
            ofBuckets?: number;
        }) => store.setExposure('c1', { checkedAt: new Date(NOW).toISOString(), publicBuckets: [], ...over });

        it('reports a clean, fully-checked run', fakeAsync(() => {
            void storeSummary({ checked: 5, unknown: 0 });
            tick();

            fixture.componentRef.setInput('connection', cloud);
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            expect(normalized('maintenance-exposure-summary')).toBe('No public buckets — 5 buckets checked.');
        }));

        // A capped clean run is the shape that most needs the disclosure: "No public buckets"
        // on its own reads as an all-clear over a connection 287 of whose buckets were never
        // asked about.
        it('never reads as an all-clear when the run was capped short of the connection', fakeAsync(() => {
            void storeSummary({ checked: 25, unknown: 0, ofBuckets: 312 });
            tick();

            fixture.componentRef.setInput('connection', cloud);
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            expect(normalized('maintenance-exposure-summary'))
                .toBe('No public buckets — 25 buckets checked.'
                + ' The connection has 312 buckets; the rest were not checked.');
        }));

        it('reports a partially-unknown run', fakeAsync(() => {
            void storeSummary({ checked: 9, unknown: 3 });
            tick();

            fixture.componentRef.setInput('connection', cloud);
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            expect(normalized('maintenance-exposure-summary'))
                .toBe('No public buckets — 9 of 12 checked, 3 could not be checked.');
        }));

        it('never renders a false all-clear when every bucket read unknown', fakeAsync(() => {
            void storeSummary({ checked: 0, unknown: 25 });
            tick();

            fixture.componentRef.setInput('connection', cloud);
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            const rendered = normalized('maintenance-exposure-summary');
            expect(rendered).toBe('Nothing could be checked — 25 buckets gave no answer.');
            expect(rendered).not.toContain('No public buckets');
        }));
    });
});

// Guards the CUSTOM_ELEMENTS_SCHEMA hazard (docs/design-notes/lint-and-type-checking.md): SvModule sets
// that schema across its declarations, so a component missing from SvModule.declarations
// degrades <app-bucket-exposure> to an empty comment with the build, lint and every hand-rolled
// TestBed spec above still green — none of those exercise SvModule's own wiring, only a
// component the spec declared directly. This reads Angular's own compiled module metadata
// (ɵmod, JIT-populated as soon as the class is evaluated — no TestBed compile needed) rather
// than re-declaring the component in a parallel TestBed, so it fails exactly when the real
// declarations array stops naming it, including a declaration dropped while tidying an
// unrelated import.
describe('SvModule', () => {
    it('declares BucketExposureComponent', () => {
        const declarations = (SvModule as unknown as {
            ɵmod: {
                declarations: unknown[];
            };
        }).ɵmod.declarations;

        expect(declarations).toContain(BucketExposureComponent);
    });
});
