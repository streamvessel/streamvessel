import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { SuggestedPlaceService } from './suggested-place.service';

const ROUTE = '/be/api/mcp/suggested-place';
const NOW = Date.parse('2026-12-14T10:00:00Z');

describe('SuggestedPlaceService', () => {
    let service: SuggestedPlaceService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ providers: [provideHttpClient(withXhr()), provideHttpClientTesting()] });
        service = TestBed.inject(SuggestedPlaceService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('saves the place on the account, and says when it could not', async () => {
        const saved = firstValueFrom(service.suggest({ connectionId: 'c1', bucket: 'b', keyPrefix: 'invoices/2026/' }));
        const put = http.expectOne(ROUTE);
        expect(put.request.method).toBe('PUT');
        expect(put.request.body).toEqual({ connectionId: 'c1', bucket: 'b', keyPrefix: 'invoices/2026/' });
        put.flush(null, { status: 204, statusText: 'No Content' });
        expect(await saved).toBe(true);

        const failed = firstValueFrom(service.suggest({ connectionId: 'c1' }));
        http.expectOne(ROUTE).flush(null, { status: 404, statusText: 'Not Found' });
        expect(await failed).toBe(false);
    });

    it('reads the place until it expires, and nothing when the server has none', async () => {
        const fresh = firstValueFrom(service.read(NOW));
        http.expectOne(ROUTE).flush({ connectionId: 'c1', bucket: 'b', keyPrefix: null, expiresAt: '2026-12-14T10:10:00Z' });
        expect(await fresh).toEqual({ connectionId: 'c1', bucket: 'b' });

        const stale = firstValueFrom(service.read(Date.parse('2026-12-14T10:11:00Z')));
        http.expectOne(ROUTE).flush({ connectionId: 'c1', expiresAt: '2026-12-14T10:10:00Z' });
        expect(await stale).toBeNull();

        const refused = firstValueFrom(service.read(NOW));
        http.expectOne(ROUTE).flush(null, { status: 404, statusText: 'Not Found' });
        expect(await refused).toBeNull();
    });

    it('clears the place, even when the server refuses', async () => {
        const cleared = firstValueFrom(service.clear());
        const del = http.expectOne(ROUTE);
        expect(del.request.method).toBe('DELETE');
        del.flush(null, { status: 404, statusText: 'Not Found' });
        await expect(cleared).resolves.toBeUndefined();
    });
});
