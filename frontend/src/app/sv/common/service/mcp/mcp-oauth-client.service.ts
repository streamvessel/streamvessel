import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { noRetry } from '../../../../interceptors/http-context-tokens';
import { AbstractApiService } from '../abstract-api-service';
import { McpOAuthClient } from '../dto/McpOAuthClient';

@Injectable({ providedIn: 'root' })
export class McpOAuthClientService extends AbstractApiService {

    API_ROUTE = '/mcp/oauth/clients';

    constructor(http: HttpClient) {
        super(http);
    }

    /**
     * 404 when no such client is registered, which includes one purged since the link was made. Not
     * retried: the page has its own Retry, and the authorize request behind it is waiting, so a
     * failure should show at once rather than after the interceptor's half-minute of backoff.
     *
     * With the consent `state`, the server also says where this request sends the code and why
     * (`redirectHost`, `redirectBasis`), and answers 404 unless it is the signed-in user's own pending
     * consent for this client.
     *
     * The id goes in the query, never the path: a metadata document's client id is a URL, and the
     * backend's container refuses the encoded slashes it would need in a path segment.
     */
    get(clientId: string, state?: string): Observable<McpOAuthClient> {
        const params: Record<string, string> = state ? { clientId, state } : { clientId };
        return this.http.get<McpOAuthClient>(this.getApiRoute(), { ...noRetry(), params });
    }
}
