import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { McpTokenOnMyConnection, McpTokenPlacesService } from './mcp-token-places.service';

describe('McpTokenPlacesService', () => {

    let service: McpTokenPlacesService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
        service = TestBed.inject(McpTokenPlacesService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
        http.verify();
    });

    it('reads the keys on the caller\'s connections', () => {
        const answer: McpTokenOnMyConnection[] = [{
            tokenId: 't1', holderEmail: 'sam@acme.io', name: 'Claude Code', kind: 'PERSONAL',
            filePermissions: ['LIST', 'OPEN'], expiresAt: null, lastUsedAt: null,
            scopes: [{ connectionId: 'c1', bucket: 'media' }],
        }];
        let got: McpTokenOnMyConnection[] | undefined;
        service.onMyConnections().subscribe(rows => got = rows);

        http.expectOne(request => request.url.endsWith('/api/mcp/tokens/on-my-connections')).flush(answer);

        expect(got).toEqual(answer);
    });

    it.each([
        ['reads a backend without the route as none', 404, { rows: [] }],
        ['passes any other failure on', 500, { failed: true }],
    ])('%s', (_, status, outcome) => {
        const seen: { rows?: McpTokenOnMyConnection[]; failed?: boolean } = {};
        service.onMyConnections().subscribe({ next: rows => seen.rows = rows, error: () => seen.failed = true });

        http.expectOne(request => request.url.endsWith('/on-my-connections')).flush(null, { status, statusText: 'Refused' });

        expect(seen).toEqual(outcome);
    });
});
