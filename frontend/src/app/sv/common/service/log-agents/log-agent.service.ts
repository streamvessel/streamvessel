import { Injectable } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AbstractApiService } from '../abstract-api-service';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { CreatedLogAgent, CreatedLogAgentSecret, CreateLogAgentRequest, LogAgent } from '../dto/LogAgent';

/** The backend's log agent routes. Creating an agent or a secret takes a browser session: a client
 *  token is refused there, so a stolen one cannot mint durable write credentials. */
@Injectable({ providedIn: 'root' })
export class LogAgentService extends AbstractApiService {

    API_ROUTE = '/ingest/agents';

    constructor(http: HttpClient) {
        super(http);
    }

    list(): Observable<LogAgent[]> {
        return this.http.get<LogAgent[]>(this.getApiRoute());
    }

    create(request: CreateLogAgentRequest): Observable<CreatedLogAgent> {
        return this.http.post<CreatedLogAgent>(this.getApiRoute(), request, this.noRetry());
    }

    /** A second secret, for rotation. Refused while two are live. */
    addSecret(agentId: string): Observable<CreatedLogAgentSecret> {
        return this.http.post<CreatedLogAgentSecret>(`${this.getApiRoute()}/${agentId}/secrets`, {}, this.noRetry());
    }

    deleteSecret(agentId: string, secretId: string): Observable<void> {
        return this.http.delete<void>(`${this.getApiRoute()}/${agentId}/secrets/${secretId}`, this.noRetry());
    }

    revoke(agentId: string): Observable<void> {
        return this.http.delete<void>(`${this.getApiRoute()}/${agentId}`, this.noRetry());
    }

    // A retried create after a late 5xx would mint a second agent or secret nobody saw.
    private noRetry() {
        return { context: new HttpContext().set(SKIP_RETRY, true) };
    }
}
