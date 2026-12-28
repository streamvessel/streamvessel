import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuditLogService, TRUNCATED_HEADER, auditLogParams } from './audit-log.service';
import { AuditLogExport, AuditLogQuery } from '../dto/AuditLog';

const QUERY: AuditLogQuery = {
    from: '2026-11-15T12:00:00.000Z', actions: [], outcomes: [], tokenIds: [], connectionIds: [],
};

describe('AuditLogService', () => {

    let service: AuditLogService;
    let httpMock: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [AuditLogService, provideHttpClient(withXhr()), provideHttpClientTesting()],
        });
        service = TestBed.inject(AuditLogService);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => httpMock.verify());

    it('reads a page with its size and cursor', () => {
        let items: unknown;
        service.page(QUERY, 'abc').subscribe(page => items = page.items);

        const req = httpMock.expectOne(r => r.url === '/be/api/mcp/audit-log');
        expect(req.request.method).toBe('GET');
        expect(req.request.params.get('from')).toBe(QUERY.from);
        expect(req.request.params.get('size')).toBe('50');
        expect(req.request.params.get('cursor')).toBe('abc');
        req.flush({ items: [], nextCursor: null });
        expect(items).toEqual([]);
    });

    it('asks for the first page with no cursor', () => {
        service.page(QUERY, null, 10).subscribe();

        const req = httpMock.expectOne(r => r.url === '/be/api/mcp/audit-log');
        expect(req.request.params.has('cursor')).toBe(false);
        expect(req.request.params.get('size')).toBe('10');
        req.flush({ items: [], nextCursor: null });
    });

    it('lists the actions of the range only', () => {
        service.actions({ from: QUERY.from, to: '2026-12-01T00:00:00.000Z' }).subscribe();

        const req = httpMock.expectOne(r => r.url === '/be/api/mcp/audit-log/actions');
        expect(req.request.params.keys()).toEqual(['from', 'to']);
        req.flush(['read_object']);
    });

    it('downloads the CSV as a blob and reads whether it was cut short', () => {
        const results: AuditLogExport[] = [];
        service.export(QUERY).subscribe(result => results.push(result));
        service.export(QUERY).subscribe(result => results.push(result));

        const [first, second] = httpMock.match(r => r.url === '/be/api/mcp/audit-log/export');
        expect(first.request.responseType).toBe('blob');
        first.flush(new Blob(['a,b'], { type: 'text/csv' }), { headers: { [TRUNCATED_HEADER]: 'true' } });
        second.flush(new Blob(['a,b'], { type: 'text/csv' }));

        expect(results.map(result => result.truncated)).toEqual([true, false]);
        expect(results[0].blob.size).toBe(3);
    });

    it('sends lists as repeated names and the search as q, leaving empty values out', () => {
        const params = auditLogParams({
            ...QUERY, to: '2026-12-01T00:00:00.000Z', actions: ['a', 'b'], outcomes: ['OK', 'ERROR'],
            tokenIds: ['t', 'none'], connectionIds: ['c'], bucket: 'photos', search: ' q4 ',
        });

        expect(params.getAll('action')).toEqual(['a', 'b']);
        expect(params.getAll('outcome')).toEqual(['OK', 'ERROR']);
        expect(params.getAll('tokenId')).toEqual(['t', 'none']);
        expect(params.getAll('connectionId')).toEqual(['c']);
        expect(params.get('bucket')).toBe('photos');
        expect(params.get('q')).toBe('q4');
        expect(auditLogParams({ ...QUERY, search: '  ' }).keys()).toEqual(['from']);
    });
});
