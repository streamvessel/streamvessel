import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AbstractApiService } from '../../../../common/service/abstract-api-service';
import { ConnectionActivityPage } from '../../../service/dto/connection-activity';

/** Entries the Activity dialog asks for at a time; the server's own default too. */
export const CONNECTION_ACTIVITY_PAGE_SIZE = 50;

/**
 * Reads one connection's activity (the server's `GET /api/s3/activity`), a page at a time, newest first.
 * The owner's only: a recipient, a missing connection and a server without the route answer 404.
 */
@Injectable({ providedIn: 'root' })
export class ConnectionActivityService extends AbstractApiService {

    API_ROUTE = '/s3/activity';

    constructor(http: HttpClient) {
        super(http);
    }

    /** The page older than `before`, an id a previous page gave as `nextBefore`; the newest without it. */
    page(connectionId: string, before?: number | null, limit = CONNECTION_ACTIVITY_PAGE_SIZE): Observable<ConnectionActivityPage> {
        let params = new HttpParams().set('connectionId', connectionId).set('limit', limit);
        if (before !== null && before !== undefined) params = params.set('before', before);
        return this.http.get<ConnectionActivityPage>(this.getApiRoute(), { params });
    }
}
