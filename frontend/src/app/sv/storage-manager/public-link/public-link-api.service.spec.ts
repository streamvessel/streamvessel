import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PublicLinkApiService, publicLinkError, publicLinkUrl } from './public-link-api.service';

describe('PublicLinkApiService', () => {
    let api: PublicLinkApiService;
    let http: HttpTestingController;
    const token = 'svpl_abc';

    beforeEach(() => {
        try {
            sessionStorage.clear();
        }
        catch { /* storage may be refused */ }
        TestBed.configureTestingModule({ providers: [provideHttpClient(withXhr()), provideHttpClientTesting()] });
        api = TestBed.inject(PublicLinkApiService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('reads a link outside /be/api, so a 401 there never sends anyone to sign in', () => {
        api.info(token).subscribe();
        const req = http.expectOne(r => r.url.endsWith('/public/links/svpl_abc'));
        expect(req.request.url).not.toContain('/api/');
        expect(req.request.headers.has('X-Link-Grant')).toBe(false);
        req.flush({});
    });

    it('sends the grant a password bought on every later read', () => {
        api.unlock(token, 'secret').subscribe();
        const unlock = http.expectOne(r => r.url.endsWith('/public/links/svpl_abc/unlock'));
        expect(unlock.request.body).toEqual({ password: 'secret' });
        unlock.flush({ grant: '123.sig' });

        api.listFolder(token, 'a/').subscribe();
        const list = http.expectOne(r => r.url.endsWith('/list'));
        expect(list.request.headers.get('X-Link-Grant')).toBe('123.sig');
        expect(list.request.params.get('path')).toBe('a/');
        list.flush({ items: [], nextContinuationToken: null });

        api.fileUrl(token, 'a/b.txt', true).subscribe(url => expect(url).toBe('https://s3/x'));
        const file = http.expectOne(r => r.url.endsWith('/file'));
        expect(file.request.headers.get('X-Link-Grant')).toBe('123.sig');
        expect(file.request.params.get('inline')).toBe('true');
        file.flush({ url: 'https://s3/x' });
    });

    it('creates, lists and revokes through the owner endpoints', () => {
        api.create({ connectionId: 'c', bucket: 'b', key: 'k', folder: false, expiresInDays: 7 }).subscribe();
        const create = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/public-links'));
        expect(create.request.body.expiresInDays).toBe(7);
        create.flush({});

        api.list('c').subscribe();
        http.expectOne(r => r.method === 'GET' && r.url.endsWith('/api/public-links') && r.params.get('connectionId') === 'c')
            .flush([]);

        api.revoke('id-1').subscribe();
        http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/public-links/id-1')).flush(null);
    });

    it('builds the page address a visitor opens', () => {
        expect(publicLinkUrl(token)).toBe(`${window.location.origin}/p/svpl_abc`);
    });

    it('reads the refusal code from an error body', () => {
        expect(publicLinkError({ error: { error: 'expired' } })).toBe('expired');
        expect(publicLinkError({ error: 'text' })).toBeUndefined();
        expect(publicLinkError(undefined)).toBeUndefined();
    });
});
