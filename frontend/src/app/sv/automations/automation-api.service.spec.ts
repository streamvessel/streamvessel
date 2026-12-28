import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AnalyticsService } from '../../service/analytics.service';
import { SKIP_RETRY } from '../../interceptors/http-context-tokens';
import { AutomationApiService } from './automation-api.service';
import { McpTokenService } from '../common/service/mcp/mcp-token.service';
import { spyObj } from '../../../testing/spy-obj';

describe('AutomationApiService', () => {
    let api: AutomationApiService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ providers: [provideHttpClient(withXhr()), provideHttpClientTesting(),
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackMcpTokenRevoke']) }] });
        api = TestBed.inject(AutomationApiService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('lists every automation in one page under /api/webhooks', () => {
        api.list().subscribe();
        const req = http.expectOne(r => r.url.endsWith('/api/webhooks'));
        expect(req.request.params.keys()).toEqual(['size']);
        expect(req.request.params.get('size')).toBe('100');
        req.flush({ items: [] });
    });

    it('counts a revoked token as a change: the server deletes the automations it set up', () => {
        let changes = 0;
        api.changed$.subscribe(() => changes++);
        TestBed.inject(McpTokenService).revoke('t1').subscribe();
        http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/mcp/tokens/t1')).flush(null);
        expect(changes).toBe(1);
    });

    it('leaves listeners alone after a secret change, which moves no folder', () => {
        let changes = 0;
        api.changed$.subscribe(() => changes++);
        api.rotateSecret('w1').subscribe();
        http.expectOne(r => r.url.endsWith('/secret/rotate')).flush({ secret: 's', previousSecretValidUntil: null });
        expect(changes).toBe(0);
    });

    it('never retries a change, and tells listeners once it lands', () => {
        let changes = 0;
        api.changed$.subscribe(() => changes++);
        api.create({} as any).subscribe();
        const req = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/webhooks'));
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        expect(changes).toBe(0);
        req.flush({ automation: {}, secret: null, approvalUrl: null });
        expect(changes).toBe(1);
    });

    it('does not count a failed change as one', () => {
        let changes = 0;
        api.changed$.subscribe(() => changes++);
        api.delete('w1').subscribe({ error: () => undefined });
        http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/webhooks/w1'))
            .flush({}, { status: 500, statusText: 'Server Error' });
        expect(changes).toBe(0);
    });

    it('reveals and rotates with POST, never a GET a cache or a retry could repeat', () => {
        api.revealSecret('w1').subscribe();
        api.rotateSecret('w1').subscribe();
        api.revealHeader('w1').subscribe();
        for (const path of ['/secret/reveal', '/secret/rotate', '/header/reveal']) {
            const req = http.expectOne(r => r.url.endsWith('/api/webhooks/w1' + path));
            expect(req.request.method).toBe('POST');
            expect(req.request.context.get(SKIP_RETRY)).toBe(true);
            req.flush({});
        }
    });

    it('approves an address with the typed confirmation', () => {
        api.approveAddress('crm.example.org', 'CRM.example.org').subscribe();
        const req = http.expectOne(r => r.url.endsWith('/api/webhooks/addresses'));
        expect(req.request.body).toEqual({ host: 'crm.example.org', confirmation: 'CRM.example.org' });
        req.flush({ address: {}, automationsStarted: 1 });
    });

    it('asks for failed deliveries only when told to', () => {
        api.deliveries('w1', true).subscribe();
        expect(http.expectOne(r => r.url.endsWith('/w1/deliveries')).request.params.get('status')).toBe('failed');
        api.deliveries('w1').subscribe();
        expect(http.expectOne(r => r.url.endsWith('/w1/deliveries')).request.params.has('status')).toBe(false);
    });
});
