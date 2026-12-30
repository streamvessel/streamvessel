import { OldVersionDaysModule } from './old-version-days.component';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { ServerFeatures } from '../../../service/server-config/server-features.service';
import { VersioningRequestsComponent } from './versioning-requests.component';
import { BucketVersioningStore } from '../../storage-manager/service/bucket-versioning-store.service';

describe('VersioningRequestsComponent', () => {
    let fixture: ComponentFixture<VersioningRequestsComponent>;
    let http: HttpTestingController;
    let forget: ReturnType<typeof vi.fn>;
    const REQUEST = { id: 'r-1', connectionId: 'c-1', bucket: 'photos', requesterEmail: 'bob@example.com', sentAt: '2026-12-10T10:00:00Z' };

    let offered: boolean;
    let changes: BehaviorSubject<void>;

    function open(assistant = true): void {
        offered = assistant;
        changes = new BehaviorSubject<void>(undefined);
        forget = vi.fn();
        TestBed.configureTestingModule({
            declarations: [VersioningRequestsComponent],
            imports: [ButtonModule, OldVersionDaysModule],
            providers: [provideHttpClient(), provideHttpClientTesting(),
                { provide: ServerFeatures, useValue: { shown: (feature: string) => feature === 'assistant' && offered, changes$: changes } },
                { provide: BucketVersioningStore, useValue: { forget } }],
        });
        http = TestBed.inject(HttpTestingController);
        fixture = TestBed.createComponent(VersioningRequestsComponent);
        fixture.componentRef.setInput('connections', [{ connectionId: 'c-1', connectionName: 'Main' }]);
        fixture.detectChanges();
    }

    afterEach(() => http.verify());

    const page = () => fixture.nativeElement as HTMLElement;
    const openRequests = () => http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/assistant/versioning-requests'));
    const click = (testId: string) => (page().querySelector(`[data-testid="${testId}"] button`) as HTMLButtonElement).click();

    it('asks nothing, and shows nothing, where the assistant is not offered', () => {
        open(false);
        http.expectNone(() => true);
        expect(page().querySelector('[data-testid="versioning-requests"]')).toBeNull();
    });

    // The desktop app may open the page before the server has said what it serves.
    it('asks once the assistant is offered, and shows nothing once it no longer is', () => {
        open(false);
        offered = true;
        changes.next();
        changes.next();
        openRequests().flush([REQUEST]);
        fixture.detectChanges();
        expect(page().querySelector('[data-testid="versioning-request"]')).not.toBeNull();
        offered = false;
        changes.next();
        fixture.detectChanges();
        expect(page().querySelector('[data-testid="versioning-requests"]')).toBeNull();
    });

    it('lists the open requests with who asked and when', () => {
        open();
        openRequests().flush([REQUEST]);
        fixture.detectChanges();
        const row = page().querySelector('[data-testid="versioning-request"]');
        expect(row.textContent).toContain('Main › photos');
        expect(row.textContent).toContain('bob@example.com');
    });

    it('turns versioning on, which answers the request, with old versions expiring after 30 days', () => {
        open();
        openRequests().flush([REQUEST]);
        fixture.detectChanges();
        click('versioning-request-turn-on');
        const turnOn = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/s3/connections/c-1/versioning'));
        expect(turnOn.request.params.get('bucket')).toBe('photos');
        expect(turnOn.request.body).toEqual({ enabled: true, expireOldVersionsAfterDays: 30 });
        turnOn.flush({ status: 'ON', oldVersionExpiry: 'EXPIRES' });
        // The menus and the Maintenance card ask the bucket again.
        expect(forget).toHaveBeenCalledWith({ connectionId: 'c-1', rootId: 'photos' });
        openRequests().flush([]);
        fixture.detectChanges();
        expect(page().querySelector('[data-testid="versioning-requests"]')).toBeNull();
    });

    it('dismisses one', () => {
        open();
        openRequests().flush([REQUEST]);
        fixture.detectChanges();
        click('versioning-request-dismiss');
        http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/assistant/versioning-requests/r-1/dismiss')).flush(null);
        openRequests().flush([]);
    });

    it('frees the row once dismissed, even when the list then fails to load', () => {
        open();
        openRequests().flush([REQUEST]);
        fixture.detectChanges();
        click('versioning-request-dismiss');
        fixture.detectChanges();
        http.expectOne(r => r.method === 'POST' && r.url.endsWith('/dismiss')).flush(null);
        openRequests().flush({}, { status: 503, statusText: 'Unavailable' });
        fixture.detectChanges();
        expect((page().querySelector('[data-testid="versioning-request-turn-on"] button') as HTMLButtonElement).disabled).toBe(false);
    });

    it('says when the storage refuses versioning', () => {
        open();
        openRequests().flush([REQUEST]);
        fixture.detectChanges();
        click('versioning-request-turn-on');
        http.expectOne(r => r.method === 'POST').flush({}, { status: 403, statusText: 'Forbidden' });
        fixture.detectChanges();
        expect(page().querySelector('[data-testid="versioning-request-problem"]').textContent).toContain('refused');
    });
});
