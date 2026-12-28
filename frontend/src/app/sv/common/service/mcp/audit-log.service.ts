import { Injectable } from '@angular/core';
import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { AbstractApiService } from '../abstract-api-service';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { AuditLogExport, AuditLogPage, AuditLogQuery } from '../dto/AuditLog';

/** Rows the page asks for at a time. */
const AUDIT_LOG_PAGE_SIZE = 50;

/** Set by the server when the export's row cap cut the file. */
export const TRUNCATED_HEADER = 'X-Audit-Log-Truncated';

/** Reads the account's activity log (the server's `/api/mcp/audit-log`). The CSV goes through HttpClient too, so a packaged app's bearer is added. */
@Injectable({ providedIn: 'root' })
export class AuditLogService extends AbstractApiService {

    API_ROUTE = '/mcp/audit-log';

    constructor(http: HttpClient) {
        super(http);
    }

    page(query: AuditLogQuery, cursor?: string | null, size = AUDIT_LOG_PAGE_SIZE): Observable<AuditLogPage> {
        let params = auditLogParams(query).set('size', size);
        if (cursor) params = params.set('cursor', cursor);
        return this.http.get<AuditLogPage>(this.getApiRoute(), { params });
    }

    /** The actions recorded in the query's time range, sorted. */
    actions(query: Pick<AuditLogQuery, 'from' | 'to'>): Observable<string[]> {
        return this.http.get<string[]>(`${this.getApiRoute()}/actions`, { params: rangeParams(query) });
    }

    export(query: AuditLogQuery): Observable<AuditLogExport> {
        return this.http.get(`${this.getApiRoute()}/export`, {
            params: auditLogParams(query), responseType: 'blob', observe: 'response',
            // A 429 means another download is running: say so now, not after the retries' wait.
            context: new HttpContext().set(SKIP_RETRY, true),
        }).pipe(map(response => ({
            blob: response.body ?? new Blob([], { type: 'text/csv' }),
            truncated: response.headers.get(TRUNCATED_HEADER) === 'true',
        })));
    }
}

/** The query as the server's parameters: lists repeat their name, empty values are left out. */
export function auditLogParams(query: AuditLogQuery): HttpParams {
    let params = rangeParams(query);
    for (const action of query.actions) params = params.append('action', action);
    for (const outcome of query.outcomes) params = params.append('outcome', outcome);
    for (const tokenId of query.tokenIds) params = params.append('tokenId', tokenId);
    for (const connectionId of query.connectionIds) params = params.append('connectionId', connectionId);
    if (query.bucket) params = params.set('bucket', query.bucket);
    const search = query.search?.trim();
    if (search) params = params.set('q', search);
    return params;
}

function rangeParams(query: Pick<AuditLogQuery, 'from' | 'to'>): HttpParams {
    const params = new HttpParams().set('from', query.from);
    return query.to ? params.set('to', query.to) : params;
}
