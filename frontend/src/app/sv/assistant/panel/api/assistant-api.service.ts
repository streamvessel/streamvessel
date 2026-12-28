import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { noRetry } from '../../../../interceptors/http-context-tokens';
import { backendBase } from '../../../../service/backend-url';
import {
    AiService, AiServiceRequest, AiServiceTestResult, AssistantThread, BucketVersioningChange, Consent, ModelList,
    ModelListRequest, Versioning,
} from './assistant-api.types';
import { versioningUrl, VersioningRequestsService } from '../../versioning-requests/versioning-requests.service';

/**
 * `backend/docs/openapi/assistant.json`. Every base URL is read per call, since a packaged app's
 * server can change.
 */
@Injectable()
export class AssistantApiService {

    constructor(private http: HttpClient, private owner: VersioningRequestsService) {
    }

    private get base(): string {
        return backendBase() + '/api/assistant';
    }

    /** A conversation as the server keeps it, for a reloaded tab. 404 once it is gone. */
    thread(threadId: string): Observable<AssistantThread> {
        return this.http.get<AssistantThread>(`${this.base}/threads/${encodeURIComponent(threadId)}`);
    }

    /** While the thread's run goes: it takes the message before its next AI call. 409 RunNotActive otherwise. */
    queueMessage(threadId: string, messageId: string, content: string): Observable<{ queued: boolean }> {
        return this.http.post<{ queued: boolean }>(`${this.base}/threads/${encodeURIComponent(threadId)}/messages`, { messageId, content });
    }

    /** The run finishes the step it is on, then ends with `sv.stopped` and RUN_FINISHED. */
    stopRun(threadId: string): Observable<void> {
        return this.http.post<void>(`${this.base}/threads/${encodeURIComponent(threadId)}/stop`, {});
    }

    aiServices(): Observable<AiService[]> {
        return this.http.get<AiService[]>(`${this.base}/ai-services`);
    }

    addAiService(request: AiServiceRequest): Observable<AiService> {
        return this.http.post<AiService>(`${this.base}/ai-services`, request);
    }

    updateAiService(id: string, request: AiServiceRequest): Observable<AiService> {
        return this.http.put<AiService>(`${this.base}/ai-services/${encodeURIComponent(id)}`, request);
    }

    deleteAiService(id: string): Observable<void> {
        return this.http.delete<void>(`${this.base}/ai-services/${encodeURIComponent(id)}`);
    }

    /** The models the AI service offers. A POST: the body may carry a key typed in the form. */
    listModels(request: ModelListRequest): Observable<ModelList> {
        // Not retried: the form asks again when it needs to, and a retry would send the key again.
        return this.http.post<ModelList>(`${this.base}/ai-services/models`, request, noRetry());
    }

    testAiService(id: string): Observable<AiServiceTestResult> {
        return this.http.post<AiServiceTestResult>(`${this.base}/ai-services/${encodeURIComponent(id)}/test`, {});
    }

    consents(): Observable<Consent[]> {
        return this.http.get<Consent[]>(`${this.base}/consents`);
    }

    /**
     * Stores "Don't ask again", for the card that offered it: the server answers 409 ConsentNotOffered
     * unless `confirmationId` names a card still waiting, offering consent, on this bucket.
     */
    addConsent(confirmationId: string, connectionId: string, bucket: string): Observable<Consent> {
        return this.http.post<Consent>(`${this.base}/consents`, { confirmationId, connectionId, bucket });
    }

    deleteConsent(id: string): Observable<void> {
        return this.http.delete<void>(`${this.base}/consents/${encodeURIComponent(id)}`);
    }

    /** Mails the owner of a connection shared with the user. A repeat within 7 days answers the earlier date. */
    askOwner(connectionId: string, bucket: string): Observable<{ sentAt: string }> {
        return this.http.post<{ sentAt: string }>(`${this.base}/versioning-requests`, { connectionId, bucket });
    }

    versioning(connectionId: string, bucket: string): Observable<{ status: Versioning }> {
        return this.http.get<{ status: Versioning }>(versioningUrl(connectionId), { params: new HttpParams().set('bucket', bucket) });
    }

    turnOnVersioning(connectionId: string, bucket: string, expireOldVersionsAfterDays: number): Observable<BucketVersioningChange> {
        return this.owner.turnOn(connectionId, bucket, expireOldVersionsAfterDays);
    }
}
