import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { McpOAuthClientService } from './mcp-oauth-client.service';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';

describe('McpOAuthClientService', () => {
    let service: McpOAuthClientService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
        service = TestBed.inject(McpOAuthClientService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('asks by query, so a metadata document client id keeps its slashes out of the path', () => {
        const clientId = 'https://claude.ai/oauth/claude-client-metadata.json';

        service.get(clientId).subscribe();
        const request = http.expectOne(r => r.url === '/be/api/mcp/oauth/clients');

        expect(request.request.params.get('clientId')).toBe(clientId);
        expect(request.request.urlWithParams).toBe('/be/api/mcp/oauth/clients?clientId=https://claude.ai/oauth/claude-client-metadata.json');
        expect(request.request.context.get(SKIP_RETRY)).toBe(true);
        request.flush({});
    });

    it('sends the consent state when it has one, so the server can say where this request goes', () => {
        service.get('abc', 'st-1').subscribe();
        const request = http.expectOne(r => r.url === '/be/api/mcp/oauth/clients');

        expect(request.request.params.get('state')).toBe('st-1');
        request.flush({});
    });
});
