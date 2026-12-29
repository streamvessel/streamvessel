import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ConnectionShareService } from './connection-share.service';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { buildShareRequest } from '../../../service/dto/connection-share';
import { SKIP_RETRY } from '../../../../../interceptors/http-context-tokens';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('ConnectionShareService', () => {
    let service: ConnectionShareService;
    let httpMock: HttpTestingController;
    let analytics: MockedObject<AnalyticsService>;

    beforeEach(() => {
        analytics = spyObj<AnalyticsService>('AnalyticsService', [
            'trackShareGranted', 'trackSharePermissionChanged', 'trackShareRevoked', 'trackInvitationAccepted', 'trackInvitationDeclined'
        ]);
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [ConnectionShareService, { provide: AnalyticsService, useValue: analytics }],
        });
        service = TestBed.inject(ConnectionShareService);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => httpMock.verify());

    it('lists the grants for one connection', () => {
        service.list('c1').subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares?connectionId=c1');
        expect(req.request.method).toBe('GET');
        req.flush([]);
    });

    it('lists every grant when no connection is named', () => {
        service.list().subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares');
        expect(req.request.method).toBe('GET');
        req.flush([]);
    });

    it('omits bucket entirely for a whole-connection grant', () => {
        service.grant(buildShareRequest('c1', 'a@b.io', '', 'READ')).subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares');
        expect(req.request.method).toBe('POST');
        expect('bucket' in req.request.body).toBe(false);
        expect('keyPrefix' in req.request.body).toBe(false);
        req.flush({});
    });

    it('splits a path into bucket and keyPrefix', () => {
        service.grant(buildShareRequest('c1', 'a@b.io', 'media/marketing/2026/', 'WRITE')).subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares');
        expect(req.request.body.bucket).toBe('media');
        expect(req.request.body.keyPrefix).toBe('marketing/2026/');
        req.flush({});
    });

    it('does not retry a grant', () => {
        service.grant(buildShareRequest('c1', 'a@b.io', '', 'READ')).subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares');
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush({});
    });

    it('tolerates a pasted s3:// path', () => {
        service.grant(buildShareRequest('c1', 'a@b.io', 's3://media/reports/', 'READ')).subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares');
        expect(req.request.body.bucket).toBe('media');
        req.flush({});
    });

    it('reports a granted share to analytics with its level and whether it was scoped', () => {
        service.grant(buildShareRequest('c1', 'a@b.io', 'media/', 'WRITE')).subscribe();
        httpMock.expectOne('/be/api/s3/shares').flush({});
        expect(analytics.trackShareGranted).toHaveBeenCalledWith('WRITE', true);
    });

    it('updates a permission', () => {
        service.updatePermission('s1', 'FULL').subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares/s1');
        expect(req.request.method).toBe('PUT');
        expect(req.request.body).toEqual({ permission: 'FULL' });
        req.flush({});
        expect(analytics.trackSharePermissionChanged).toHaveBeenCalledWith('FULL');
    });

    it('sends history with the level only when asked to', () => {
        service.updatePermission('s1', 'FULL', 'PURGE').subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares/s1');
        expect(req.request.body).toEqual({ permission: 'FULL', history: 'PURGE' });
        req.flush({});
    });

    it('learns the backend knows history from any share answer that names it', () => {
        service.list('c1').subscribe();
        httpMock.expectOne('/be/api/s3/shares?connectionId=c1').flush([]);
        expect(service.servesHistory()).toBe(false);

        service.list('c1').subscribe();
        httpMock.expectOne('/be/api/s3/shares?connectionId=c1').flush([{ shareId: 's1' }]);
        expect(service.servesHistory()).toBe(false);

        service.grant(buildShareRequest('c1', 'a@b.io', '', 'READ')).subscribe();
        httpMock.expectOne('/be/api/s3/shares').flush({ shareId: 's2', history: 'NONE' });
        expect(service.servesHistory()).toBe(true);
    });

    it('leaves history out of a grant unless one is given', () => {
        expect(buildShareRequest('c1', 'a@b.io', '', 'READ')).toEqual({ connectionId: 'c1', recipientEmail: 'a@b.io', permission: 'READ' });
        expect(buildShareRequest('c1', 'a@b.io', '', 'FULL', 'PURGE').history).toBe('PURGE');
    });

    it('revokes a share, and does not retry it', () => {
        service.revoke('s1').subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares/s1');
        expect(req.request.method).toBe('DELETE');
        // A retried revoke after a late 5xx 404s and reports failure on work that succeeded.
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush(null);
        expect(analytics.trackShareRevoked).toHaveBeenCalled();
    });

    it('asks the backend to notify a recipient again', () => {
        service.notify('s1').subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares/s1/notify');
        expect(req.request.method).toBe('POST');
        req.flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('lists pending invitations', () => {
        service.pending().subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares/received/pending');
        expect(req.request.method).toBe('GET');
        req.flush([]);
    });

    it('accepts an invitation, does not retry it, and reports it to analytics', () => {
        service.accept('c1').subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares/received/c1/accept');
        expect(req.request.method).toBe('POST');
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush(null);
        expect(analytics.trackInvitationAccepted).toHaveBeenCalled();
    });

    it('declines an invitation, does not retry it, and reports it to analytics', () => {
        service.decline('c1', 'invitation').subscribe();
        const req = httpMock.expectOne('/be/api/s3/shares/received/c1');
        expect(req.request.method).toBe('DELETE');
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush(null);
        expect(analytics.trackInvitationDeclined).toHaveBeenCalledWith('invitation');
    });
});
