import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { TagModule } from 'primeng/tag';
import { ButtonModule } from 'primeng/button';
import { BucketVersioningComponent } from './bucket-versioning.component';
import { lifecycleFact, unchangeableReason, versioningReading } from './bucket-versioning-wording';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { BucketVersioningFacts } from '../../service/dto/object-version';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { VersioningRequestsService } from '../../../assistant/versioning-requests/versioning-requests.service';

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
        await TestBed.configureTestingModule({
            declarations: [BucketVersioningComponent],
            imports: [TagModule, ButtonModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: BucketVersioningStore, useValue: {
                    status: () => of('UNKNOWN'), facts: () => facts,
                } },
                { provide: VersioningRequestsService, useValue: requests },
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
});
