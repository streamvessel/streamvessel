import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { TagModule } from 'primeng/tag';
import { ButtonModule } from 'primeng/button';
import { BucketVersioningComponent } from './bucket-versioning.component';
import { lifecycleFact, unchangeableReason, versioningReading } from './bucket-versioning-wording';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { BucketVersioningFacts } from '../../service/dto/object-version';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { VersioningRequestsService } from '../../../assistant/versioning-requests/versioning-requests.service';
import { MaintenanceService } from '../../service/maintenance.service';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { HISTORY_ATTENTION_BYTES, HistorySize } from '../../service/dto/history-size';
import { historyFailureMessage, historyLabel } from './bucket-versioning-wording';
import { HttpErrorResponse } from '@angular/common/http';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';

const measured = (overrides: Partial<HistorySize> = {}): HistorySize => ({
    bucket: 'photos', noncurrentBytes: 2048, noncurrentVersions: 3, deleteMarkers: 1, partial: false, passes: 1,
    startedAt: '2026-09-20T10:00:00Z', measuredAt: '2026-09-20T10:00:00Z', expiryRule: false, ...overrides,
});

const owned: S3Connection = {
    connectionId: 'c1', connectionName: 'Prod', accessKey: '', secretKey: '',
    serviceEndpoint: 'https://s3.example.com', type: ConnectionTypeEnum.cloud, owned: true,
};

describe('bucket versioning wording', () => {
    const on: BucketVersioningFacts = { status: 'ON', canChange: true, deletedFiles: true };

    it('names each state, and the provider where it runs versioning', () => {
        expect(versioningReading('ON', on).label).toBe('On');
        expect(versioningReading('SUSPENDED', on).label).toBe('Suspended');
        expect(versioningReading('NEVER_ON', on).label).toBe('Off');
        expect(versioningReading('NOT_SUPPORTED', null).label).toBe('Not supported');
        expect(versioningReading('ON', { ...on, managedByProvider: true }).label).toBe('Managed by provider');
    });

    it('says what the lifecycle rule does to old versions', () => {
        expect(lifecycleFact({ ...on, oldVersionExpiry: 'EXPIRES', expireOldVersionsAfterDays: 30 }))
            .toBe('A lifecycle rule removes old versions 30 days after they are replaced.');
        expect(lifecycleFact({ ...on, oldVersionExpiry: 'KEPT_UNTIL_DELETED' })).toContain('kept, and billed');
        expect(lifecycleFact({ ...on, status: 'NEVER_ON', oldVersionExpiry: 'KEPT_UNTIL_DELETED' })).toBeNull();
    });

    it('says why versioning cannot be changed here', () => {
        expect(unchangeableReason(on)).toBeNull();
        expect(unchangeableReason({ ...on, canChange: false, objectLock: true })).toContain('Object Lock');
        expect(unchangeableReason({ ...on, canChange: false, managedByProvider: true })).toContain('provider manages');
        // An older backend says nothing either way.
        expect(unchangeableReason({ status: 'ON', canChange: false, deletedFiles: false })).toBeNull();
    });
});

describe('BucketVersioningComponent', () => {
    let fixture: ComponentFixture<BucketVersioningComponent>;
    let component: BucketVersioningComponent;
    let facts: BehaviorSubject<BucketVersioningFacts | null>;
    let requests: { turnOn: ReturnType<typeof vi.fn>; suspend: ReturnType<typeof vi.fn> };
    let maintenance: { measureHistory: ReturnType<typeof vi.fn>; noteExpiryRule: ReturnType<typeof vi.fn> };
    let stored: Record<string, HistorySize>;

    const byId = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const text = (id: string) => byId(id)?.textContent?.replace(/\s+/g, ' ').trim();

    function show(connection: S3Connection, initial: BucketVersioningFacts | null): void {
        facts.next(initial);
        component.connection = connection;
        component.bucket = 'photos';
        component.ngOnChanges();
        fixture.detectChanges();
    }

    beforeEach(async () => {
        facts = new BehaviorSubject<BucketVersioningFacts | null>(null);
        requests = { turnOn: vi.fn(() => of({})), suspend: vi.fn(() => of({})) };
        maintenance = { measureHistory: vi.fn(() => of(measured())), noteExpiryRule: vi.fn(() => Promise.resolve()) };
        stored = {};
        await TestBed.configureTestingModule({
            declarations: [BucketVersioningComponent],
            imports: [TagModule, ButtonModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: BucketVersioningStore, useValue: {
                    status: () => of('UNKNOWN'), facts: () => facts,
                } },
                { provide: VersioningRequestsService, useValue: requests },
                { provide: MaintenanceService, useValue: maintenance },
                { provide: MaintenanceResultStore, useValue: {
                    getHistory: (_connection: string, bucket: string) => Promise.resolve(stored[bucket]),
                } },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(BucketVersioningComponent);
        component = fixture.componentInstance;
    });

    it('shows nothing to a share recipient', () => {
        show({ ...owned, owned: false }, { status: 'ON', canChange: false, deletedFiles: true });
        expect(byId('maintenance-versioning')).toBeNull();
    });

    it('shows the state, MFA delete and Object Lock read-only, and the lifecycle fact', () => {
        show(owned, {
            status: 'ON', canChange: false, deletedFiles: true, mfaDelete: true, objectLock: true,
            oldVersionExpiry: 'KEPT_UNTIL_DELETED',
        });

        expect(text('maintenance-versioning-status')).toContain('On');
        expect(byId('maintenance-versioning-mfa')).not.toBeNull();
        expect(byId('maintenance-versioning-lock')).not.toBeNull();
        expect(text('maintenance-versioning-lifecycle')).toContain('kept, and billed');
        expect(byId('maintenance-versioning-suspend')).toBeNull();
        expect(text('maintenance-versioning-why')).toContain('Object Lock');
    });

    it('turns versioning on only after a confirmation that names the cost', () => {
        show(owned, { status: 'NEVER_ON', canChange: true, deletedFiles: true });

        byId('maintenance-versioning-on')!.click();
        fixture.detectChanges();
        expect(requests.turnOn).not.toHaveBeenCalled();
        expect(text('maintenance-versioning-confirm')).toContain('Turn on versioning?');

        byId('maintenance-versioning-apply')!.click();
        fixture.detectChanges();
        expect(requests.turnOn).toHaveBeenCalledWith('c1', 'photos', component.days);
        expect(byId('maintenance-versioning-confirm')).toBeNull();
    });

    it('suspends after saying deletes become permanent', () => {
        show(owned, { status: 'ON', canChange: true, deletedFiles: true });

        byId('maintenance-versioning-suspend')!.click();
        fixture.detectChanges();
        expect(text('maintenance-versioning-confirm')).toContain('permanent');

        byId('maintenance-versioning-apply')!.click();
        expect(requests.suspend).toHaveBeenCalledWith('c1', 'photos');
    });

    it('keeps the confirmation open and says why when the change is refused', () => {
        requests.suspend.mockReturnValue(throwError(() => new Error('Refused')));
        show(owned, { status: 'ON', canChange: true, deletedFiles: true });

        byId('maintenance-versioning-suspend')!.click();
        fixture.detectChanges();
        byId('maintenance-versioning-apply')!.click();
        fixture.detectChanges();

        expect(byId('maintenance-versioning-confirm')).not.toBeNull();
        expect(byId('maintenance-versioning-problem')).not.toBeNull();
    });

    it('offers no change on a backend that does not say it can (an older one)', () => {
        show(owned, null);
        expect(byId('maintenance-versioning')).not.toBeNull();
        expect(byId('maintenance-versioning-on')).toBeNull();
        expect(byId('maintenance-versioning-suspend')).toBeNull();
    });

    it('measures the history on a versioned bucket and says what CloudWatch leaves out', () => {
        show(owned, { status: 'ON', canChange: true, deletedFiles: true, oldVersionExpiry: 'KEPT_UNTIL_DELETED' });
        expect(text('maintenance-versioning-history')).toContain('Not measured');

        byId('maintenance-versioning-history-measure')!.click();
        fixture.detectChanges();

        expect(maintenance.measureHistory).toHaveBeenCalledWith(owned, 'photos', false, undefined, expect.anything());
        expect(text('maintenance-versioning-history-size')).toBe(historyLabel(measured()));
        expect(byId('maintenance-versioning-history-note')).not.toBeNull();
        expect(byId('maintenance-versioning-history-attention')).toBeNull();
    });

    it('offers no history size on a bucket that never kept versions', () => {
        show(owned, { status: 'NEVER_ON', canChange: true, deletedFiles: true });
        expect(byId('maintenance-versioning-history')).toBeNull();
    });

    it('shows the stored reading and flags a large history nothing expires', async () => {
        stored = { photos: measured({ noncurrentBytes: HISTORY_ATTENTION_BYTES }) };
        show(owned, { status: 'ON', canChange: true, deletedFiles: true, oldVersionExpiry: 'KEPT_UNTIL_DELETED' });
        await fixture.whenStable();
        fixture.detectChanges();

        expect(byId('maintenance-versioning-history-attention')).not.toBeNull();
        expect(text('maintenance-versioning-history-measure')).toContain('Re-measure');
    });

    it('adds the expiry rule to a bucket already on, and the history stops needing attention', async () => {
        requests.turnOn.mockReturnValue(of({ status: 'ON', oldVersionExpiry: 'EXPIRES' }));
        stored = { photos: measured({ noncurrentBytes: HISTORY_ATTENTION_BYTES }) };
        show(owned, { status: 'ON', canChange: true, deletedFiles: true, oldVersionExpiry: 'KEPT_UNTIL_DELETED' });
        await fixture.whenStable();
        fixture.detectChanges();

        byId('maintenance-versioning-expire')!.click();
        fixture.detectChanges();
        expect(text('maintenance-versioning-confirm')).toContain('Expire old versions?');
        byId('maintenance-versioning-apply')!.click();
        fixture.detectChanges();

        expect(requests.turnOn).toHaveBeenCalledWith('c1', 'photos', component.days);
        expect(maintenance.noteExpiryRule).toHaveBeenCalledWith('c1', 'photos', expect.objectContaining({ expiryRule: false }));
        expect(byId('maintenance-versioning-history-attention')).toBeNull();
    });

    it('keeps the history flagged and says why when the provider refuses the rule', async () => {
        requests.turnOn.mockReturnValue(of({ status: 'ON', oldVersionExpiry: 'FAILED', provider: { message: 'Access Denied' } }));
        stored = { photos: measured({ noncurrentBytes: HISTORY_ATTENTION_BYTES }) };
        show(owned, { status: 'ON', canChange: true, deletedFiles: true, oldVersionExpiry: 'KEPT_UNTIL_DELETED' });
        await fixture.whenStable();
        fixture.detectChanges();

        byId('maintenance-versioning-expire')!.click();
        fixture.detectChanges();
        byId('maintenance-versioning-apply')!.click();
        fixture.detectChanges();

        expect(maintenance.noteExpiryRule).not.toHaveBeenCalled();
        expect(byId('maintenance-versioning-history-attention')).not.toBeNull();
        expect(fixture.nativeElement.textContent).toContain('The rule could not be added');
        expect(fixture.nativeElement.textContent).toContain('Access Denied');
    });

    it('keeps Stop on the new bucket\'s walk when the one it replaced ends late', () => {
        const first = new Subject<HistorySize>();
        const second = new Subject<HistorySize>();
        maintenance.measureHistory.mockReturnValueOnce(first).mockReturnValueOnce(second);
        show(owned, { status: 'ON', canChange: true, deletedFiles: true });
        byId('maintenance-versioning-history-measure')!.click();

        component.bucket = 'archive';
        component.ngOnChanges();
        fixture.detectChanges();
        byId('maintenance-versioning-history-measure')!.click();
        first.complete();
        fixture.detectChanges();

        expect(component.measuring).toBe(true);
    });

    it('offers no expiry rule where one already removes old versions', () => {
        show(owned, { status: 'ON', canChange: true, deletedFiles: true, oldVersionExpiry: 'EXPIRES', expireOldVersionsAfterDays: 30 });
        expect(byId('maintenance-versioning-expire')).toBeNull();
    });

    it('says which permission a refused walk lacks', () => {
        maintenance.measureHistory.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403 })));
        show(owned, { status: 'ON', canChange: true, deletedFiles: true });

        byId('maintenance-versioning-history-measure')!.click();
        fixture.detectChanges();

        expect(text('maintenance-versioning-history-problem')).toContain('s3:ListBucketVersions');
        expect(historyFailureMessage(new UnsupportedByConnector('measureHistoryChunk', 's3'))).toContain('cannot list old versions');
    });
});
