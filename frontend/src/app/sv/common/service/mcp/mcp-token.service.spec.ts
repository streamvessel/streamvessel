import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { McpTokenService } from './mcp-token.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { spyObj } from '../../../../../testing/spy-obj';

const EXPIRES_AT = '2026-12-23T10:00:00.000Z';

describe('McpTokenService', () => {

    let service: McpTokenService;
    let httpMock: HttpTestingController;
    let analytics: MockedObject<AnalyticsService>;

    beforeEach(() => {
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackMcpTokenCreate', 'trackMcpTokenRevoke']);

        TestBed.configureTestingModule({
            providers: [
                McpTokenService,
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                { provide: AnalyticsService, useValue: analytics }
            ]
        });

        service = TestBed.inject(McpTokenService);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => httpMock.verify());

    // Relative, not absolute: Angular's built-in XSRF interceptor attaches X-XSRF-TOKEN
    // only to relative same-origin requests.
    it('lists from a relative /be/api/mcp/tokens', () => {
        service.list().subscribe();

        const req = httpMock.expectOne('/be/api/mcp/tokens');
        expect(req.request.method).toBe('GET');
        req.flush([]);
    });

    it('does not skip retry on the list GET', () => {
        service.list().subscribe();
        const req = httpMock.expectOne('/be/api/mcp/tokens');
        expect(req.request.context.get(SKIP_RETRY)).toBe(false);
        req.flush([]);
    });

    it('posts the create request body', () => {
        service.create({ name: 'laptop', filePermissions: ['LIST', 'OPEN'], expiresAt: EXPIRES_AT }).subscribe();

        const req = httpMock.expectOne('/be/api/mcp/tokens');
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({ name: 'laptop', filePermissions: ['LIST', 'OPEN'], expiresAt: EXPIRES_AT });
        req.flush({ id: 'a1', name: 'laptop', scope: 'READ', token: 'svmcp_x' });
    });

    // RetryInterceptor retries any 5xx five times with no method check. A 5xx returned
    // after the row commits would mint duplicate tokens.
    it('skips retry on create', () => {
        service.create({ name: 'laptop', filePermissions: ['LIST', 'OPEN'], expiresAt: EXPIRES_AT }).subscribe();
        const req = httpMock.expectOne('/be/api/mcp/tokens');
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush({ id: 'a1', name: 'laptop', scope: 'READ', token: 'svmcp_x' });
    });

    it('tracks the create event with the preset the permissions match', () => {
        service.create({ name: 'ci', filePermissions: ['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'], expiresAt: EXPIRES_AT }).subscribe();
        httpMock.expectOne('/be/api/mcp/tokens')
            .flush({ id: 'a1', name: 'ci', scope: 'FULL', token: 'svmcp_x' });
        expect(analytics.trackMcpTokenCreate).toHaveBeenCalledWith('full', false);
    });

    it('sends the scopes and tracks the token as scoped', () => {
        const scopes = [{ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }];
        service.create({ name: 'ci', filePermissions: ['LIST', 'WRITE'], expiresAt: EXPIRES_AT, scopes }).subscribe();
        const req = httpMock.expectOne('/be/api/mcp/tokens');
        expect(req.request.body.scopes).toEqual(scopes);
        req.flush({ id: 'a1', name: 'ci', scope: 'READ', token: 'svmcp_x' });
        expect(analytics.trackMcpTokenCreate).toHaveBeenCalledWith('custom', true);
    });

    it('deletes by id and skips retry', () => {
        service.revoke('a1').subscribe();

        const req = httpMock.expectOne('/be/api/mcp/tokens/a1');
        expect(req.request.method).toBe('DELETE');
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush(null);

        expect(analytics.trackMcpTokenRevoke).toHaveBeenCalled();
    });

    it('does not track create when the request fails', () => {
        service.create({ name: 'laptop', filePermissions: ['LIST', 'OPEN'], expiresAt: EXPIRES_AT })
            .subscribe({ error: () => { } });
        httpMock.expectOne('/be/api/mcp/tokens')
            .flush(null, { status: 500, statusText: 'Server Error' });
        expect(analytics.trackMcpTokenCreate).not.toHaveBeenCalled();
    });

    it('reads the list once for every subscriber, and again after a create', () => {
        const seen: number[] = [];
        service.tokens$.subscribe(list => seen.push(list.length));
        service.tokens$.subscribe();
        httpMock.expectOne('/be/api/mcp/tokens').flush([{ id: 'a' }]);
        expect(seen).toEqual([1]);

        const created: string[] = [];
        service.created$.subscribe(token => created.push(token.id));
        service.create({ name: 'n', filePermissions: ['LIST'], expiresAt: EXPIRES_AT }, 'share_dialog').subscribe();
        httpMock.expectOne(r => r.method === 'POST').flush({ id: 'b', name: 'n', scope: null, token: 'svmcp_x' });
        httpMock.expectOne(r => r.method === 'GET').flush([{ id: 'a' }, { id: 'b' }]);
        expect(seen).toEqual([1, 2]);
        expect(created).toEqual(['b']);
        expect(analytics.trackMcpTokenCreate).toHaveBeenCalledWith('custom', false, 'share_dialog');
    });

    it('reads the list again after a revoke, and a failed read is an empty list', () => {
        const seen: number[] = [];
        service.tokens$.subscribe(list => seen.push(list.length));
        httpMock.expectOne('/be/api/mcp/tokens').flush([{ id: 'a' }]);
        service.revoke('a').subscribe();
        httpMock.expectOne(r => r.method === 'DELETE').flush(null);
        httpMock.expectOne(r => r.method === 'GET').flush(null, { status: 500, statusText: 'Server Error' });
        expect(seen).toEqual([1, 0]);
    });

    it('replays nothing while a refresh is out, so a later subscriber never sees the old list', () => {
        service.tokens$.subscribe();
        httpMock.expectOne('/be/api/mcp/tokens').flush([{ id: 'a' }]);

        service.refresh();
        const seen: string[][] = [];
        service.tokens$.subscribe(list => seen.push(list.map(t => t.id)));
        expect(seen).toEqual([]);
        httpMock.expectOne('/be/api/mcp/tokens').flush([{ id: 'b' }]);
        expect(seen).toEqual([['b']]);
    });

    it('adds a place without blank fields, and removes one by its id', () => {
        service.addScope('t1', { connectionId: 'c1', bucket: 'media', keyPrefix: '' }).subscribe();
        const add = httpMock.expectOne('/be/api/mcp/tokens/t1/scopes');
        expect(add.request.method).toBe('POST');
        expect(add.request.body).toEqual({ connectionId: 'c1', bucket: 'media' });
        expect(add.request.context.get(SKIP_RETRY)).toBe(true);
        add.flush({ id: 't1' });

        service.removeScope('t1', 's9').subscribe();
        const remove = httpMock.expectOne('/be/api/mcp/tokens/t1/scopes/s9');
        expect(remove.request.method).toBe('DELETE');
        remove.flush({ id: 't1' });
    });

    it('names the refusals the server gives for places', () => {
        expect(McpTokenService.placeRefusal({ status: 409, error: { errorCode: 'LastTokenScope' } })).toBe('LastTokenScope');
        expect(McpTokenService.placeRefusal({ status: 409, error: { errorCode: 'Other' } })).toBeNull();
        expect(McpTokenService.placeRefusal({ status: 404 })).toBeNull();
    });
});
