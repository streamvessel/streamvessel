import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { LogAgentService } from './log-agent.service';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';

describe('LogAgentService', () => {

    let service: LogAgentService;
    let httpMock: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [LogAgentService, provideHttpClient(withXhr()), provideHttpClientTesting()]
        });
        service = TestBed.inject(LogAgentService);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => httpMock.verify());

    // Relative: Angular's XSRF interceptor attaches its header to same-origin relative requests only,
    // and creating an agent is session-only.
    it('lists from a relative /be/api/ingest/agents, retrying as any GET', () => {
        service.list().subscribe();
        const req = httpMock.expectOne('/be/api/ingest/agents');
        expect(req.request.method).toBe('GET');
        expect(req.request.context.get(SKIP_RETRY)).toBe(false);
        req.flush([]);
    });

    it('posts the create request, never retried', () => {
        service.create({ name: 'web', connectionId: 'c1', bucket: 'logs', prefix: 'agents/' }).subscribe();
        const req = httpMock.expectOne('/be/api/ingest/agents');
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({ name: 'web', connectionId: 'c1', bucket: 'logs', prefix: 'agents/' });
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush({});
    });

    it('adds a secret to the agent, never retried', () => {
        service.addSecret('ag1').subscribe();
        const req = httpMock.expectOne('/be/api/ingest/agents/ag1/secrets');
        expect(req.request.method).toBe('POST');
        expect(req.request.context.get(SKIP_RETRY)).toBe(true);
        req.flush({});
    });

    it('deletes one secret', () => {
        service.deleteSecret('ag1', 's1').subscribe();
        const req = httpMock.expectOne('/be/api/ingest/agents/ag1/secrets/s1');
        expect(req.request.method).toBe('DELETE');
        req.flush(null);
    });

    it('revokes the agent', () => {
        service.revoke('ag1').subscribe();
        const req = httpMock.expectOne('/be/api/ingest/agents/ag1');
        expect(req.request.method).toBe('DELETE');
        req.flush(null);
    });
});
