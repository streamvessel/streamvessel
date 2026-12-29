import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ConnectionActivityService } from './connection-activity.service';
import { ConnectionActivityPage } from '../../../service/dto/connection-activity';

describe('ConnectionActivityService', () => {

    let service: ConnectionActivityService;
    let httpMock: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [ConnectionActivityService, provideHttpClient(withXhr()), provideHttpClientTesting()],
        });
        service = TestBed.inject(ConnectionActivityService);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => httpMock.verify());

    it('asks for the newest page of one connection, with no before', () => {
        let page: ConnectionActivityPage | undefined;
        service.page('c1').subscribe(answer => page = answer);

        const req = httpMock.expectOne(r => r.url === '/be/api/s3/activity');
        expect(req.request.method).toBe('GET');
        expect(req.request.params.get('connectionId')).toBe('c1');
        expect(req.request.params.get('limit')).toBe('50');
        expect(req.request.params.has('before')).toBe(false);
        req.flush({ entries: [], nextBefore: 120 });
        expect(page).toEqual({ entries: [], nextBefore: 120 });
    });

    it('passes a page\'s nextBefore back as before', () => {
        service.page('c1', 120, 10).subscribe();

        const req = httpMock.expectOne(r => r.url === '/be/api/s3/activity');
        expect(req.request.params.get('before')).toBe('120');
        expect(req.request.params.get('limit')).toBe('10');
        req.flush({ entries: [], nextBefore: null });
    });

    it('treats a null before as the first page', () => {
        service.page('c1', null).subscribe();

        const req = httpMock.expectOne(r => r.url === '/be/api/s3/activity');
        expect(req.request.params.has('before')).toBe(false);
        req.flush({ entries: [], nextBefore: null });
    });
});
