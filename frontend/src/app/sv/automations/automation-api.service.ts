import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable, Subject, map, merge } from 'rxjs';
import { tap } from 'rxjs/operators';
import { backendBase } from '../../service/backend-url';
import { SKIP_RETRY } from '../../interceptors/http-context-tokens';
import { McpTokenService } from '../common/service/mcp/mcp-token.service';
import {
    ActivityEntry, ApprovedAddress, ApprovedAddressResult, Automation, AutomationForm, AutomationPage,
    CreateAutomationRequest, CreatedAutomation, Delivery, HeaderRequest, SecretResponse, TestResult
} from './automation';

/**
 * Client for `/be/api/webhooks` (`backend/docs/design-notes/webhook-api.md`).
 *
 * Calls that change something skip the retry interceptor, so a retried create can't make two automations.
 *
 * `changed$` fires when automations are added, edited or deleted, or a token is revoked (which deletes
 * its automations). The Explorer's folder markers refresh on it.
 */
@Injectable({ providedIn: 'root' })
export class AutomationApiService {

    private readonly changes = new Subject<void>();
    readonly changed$: Observable<void>;

    constructor(private http: HttpClient, tokens: McpTokenService) {
        this.changed$ = merge(this.changes, tokens.revoked$.pipe(map(() => undefined)));
    }

    private get base(): string {
        // Read per call: a packaged app's server address can change.
        return backendBase() + '/api/webhooks';
    }

    /** All automations: the server allows at most 25 per user, so one page of 100 holds them all. */
    list(): Observable<AutomationPage> {
        return this.http.get<AutomationPage>(this.base, { params: new HttpParams().set('size', 100) });
    }

    get(id: string): Observable<Automation> {
        return this.http.get<Automation>(`${this.base}/${id}`);
    }

    create(request: CreateAutomationRequest): Observable<CreatedAutomation> {
        return this.change(this.http.post<CreatedAutomation>(this.base, request, noRetry()));
    }

    update(id: string, form: AutomationForm): Observable<Automation> {
        return this.change(this.http.put<Automation>(`${this.base}/${id}`, form, noRetry()));
    }

    delete(id: string): Observable<void> {
        return this.change(this.http.delete<void>(`${this.base}/${id}`, noRetry()));
    }

    pause(id: string): Observable<Automation> {
        return this.http.post<Automation>(`${this.base}/${id}/pause`, null, noRetry());
    }

    resume(id: string): Observable<Automation> {
        return this.http.post<Automation>(`${this.base}/${id}/resume`, null, noRetry());
    }

    test(id: string): Observable<TestResult> {
        return this.http.post<TestResult>(`${this.base}/${id}/test`, null, noRetry());
    }

    /** "Send a test file" from the new-automation form. Also approves the host. */
    testDraft(request: CreateAutomationRequest): Observable<TestResult> {
        return this.http.post<TestResult>(`${this.base}/test`, request, noRetry());
    }

    deliveries(id: string, failedOnly = false): Observable<{ items: Delivery[] }> {
        const params = failedOnly ? new HttpParams().set('status', 'failed') : undefined;
        return this.http.get<{ items: Delivery[] }>(`${this.base}/${id}/deliveries`, { params });
    }

    activity(id: string): Observable<{ items: ActivityEntry[] }> {
        return this.http.get<{ items: ActivityEntry[] }>(`${this.base}/${id}/activity`);
    }

    revealSecret(id: string): Observable<SecretResponse> {
        return this.http.post<SecretResponse>(`${this.base}/${id}/secret/reveal`, null, noRetry());
    }

    rotateSecret(id: string): Observable<SecretResponse> {
        return this.http.post<SecretResponse>(`${this.base}/${id}/secret/rotate`, null, noRetry());
    }

    setSecret(id: string, secret: string): Observable<void> {
        return this.http.put<void>(`${this.base}/${id}/secret`, { secret }, noRetry());
    }

    setHeader(id: string, header: HeaderRequest): Observable<Automation> {
        return this.http.put<Automation>(`${this.base}/${id}/header`, header, noRetry());
    }

    clearHeader(id: string): Observable<void> {
        return this.http.delete<void>(`${this.base}/${id}/header`, noRetry());
    }

    revealHeader(id: string): Observable<HeaderRequest> {
        return this.http.post<HeaderRequest>(`${this.base}/${id}/header/reveal`, null, noRetry());
    }

    addresses(): Observable<{ items: ApprovedAddress[] }> {
        return this.http.get<{ items: ApprovedAddress[] }>(`${this.base}/addresses`);
    }

    approveAddress(host: string, confirmation: string): Observable<ApprovedAddressResult> {
        return this.http.post<ApprovedAddressResult>(`${this.base}/addresses`, { host, confirmation }, noRetry());
    }

    removeAddress(id: string): Observable<{ automationsWaitingForApproval: number }> {
        return this.http.delete<{ automationsWaitingForApproval: number }>(`${this.base}/addresses/${id}`, noRetry());
    }

    private change<T>(call: Observable<T>): Observable<T> {
        return call.pipe(tap(() => this.changes.next()));
    }
}

function noRetry() {
    return { context: new HttpContext().set(SKIP_RETRY, true) };
}
