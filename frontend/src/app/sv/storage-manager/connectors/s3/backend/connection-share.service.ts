import { Injectable } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { AbstractApiService } from '../../../../common/service/abstract-api-service';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { SKIP_RETRY } from '../../../../../interceptors/http-context-tokens';
import {
    AccessLevel, ConnectionShare, PendingInvitation, ShareRequest, ShareUploads,
} from '../../../service/dto/connection-share';
import { HistoryAccess } from '../../../common/history-access';
import { carriesHistory } from '../../../common/access-level';

/**
 * Grants of scoped access to a storage connection. Backend-only by nature — there is no local
 * implementation to dispatch to, so this deliberately does not go through
 * DynamicS3ConnectionService. Callers gate on `ServerFeatures.shown('sharing')` instead.
 */
@Injectable({ providedIn: 'root' })
export class ConnectionShareService extends AbstractApiService {

    API_ROUTE = '/s3/shares';

    /** Set once any share this backend answered named its history: an empty list alone cannot say. */
    private historySeen = false;

    constructor(http: HttpClient, private analytics: AnalyticsService) {
        super(http);
    }

    /** Whether this backend has shown it knows a share's history in an answer this session. */
    servesHistory(): boolean {
        return this.historySeen;
    }

    list(connectionId?: string): Observable<ConnectionShare[]> {
        const options = connectionId ? { params: { connectionId } } : {};
        return this.http.get<ConnectionShare[]>(this.getApiRoute(), options)
            .pipe(tap(shares => this.noteHistory(shares)));
    }

    grant(request: ShareRequest): Observable<ConnectionShare> {
        return this.http.post<ConnectionShare>(this.getApiRoute(), request, this.noRetry())
            .pipe(tap(share => {
                this.noteHistory([share]);
                this.analytics.trackShareGranted(request.permission, !!request.bucket);
            }));
    }

    /** `history` left out keeps what the share holds, lowered to what the new level can hold. */
    updatePermission(shareId: string, permission: AccessLevel, history?: HistoryAccess): Observable<ConnectionShare> {
        const body = history === undefined ? { permission } : { permission, history };
        return this.http.put<ConnectionShare>(`${this.getApiRoute()}/${shareId}`, body)
            .pipe(tap(share => {
                this.noteHistory([share]);
                this.analytics.trackSharePermissionChanged(permission);
            }));
    }

    revoke(shareId: string): Observable<void> {
        return this.http.delete<void>(`${this.getApiRoute()}/${shareId}`, this.noRetry())
            .pipe(tap(() => this.analytics.trackShareRevoked()));
    }

    /** Ask for another email about an existing grant. 202 — the send happens afterwards. */
    notify(shareId: string): Observable<void> {
        return this.http.post<void>(`${this.getApiRoute()}/${shareId}/notify`, null, this.noRetry());
    }

    /** What an Upload only person sent through this share; the owner's alone. */
    uploads(shareId: string): Observable<ShareUploads> {
        return this.http.get<ShareUploads>(`${this.getApiRoute()}/${shareId}/uploads`);
    }

    pending(): Observable<PendingInvitation[]> {
        return this.http.get<PendingInvitation[]>(`${this.getApiRoute()}/received/pending`)
            .pipe(tap(invitations => this.noteHistory((invitations ?? []).flatMap(invitation => invitation?.scopes ?? []))));
    }

    accept(connectionId: string): Observable<void> {
        return this.http.post<void>(`${this.getApiRoute()}/received/${connectionId}/accept`, null, this.noRetry())
            .pipe(tap(() => this.analytics.trackInvitationAccepted()));
    }

    /** `source` separates refusing an offer from leaving something already accepted: counting the
     *  second as a refusal would bias invitation conversion downward. */
    decline(connectionId: string, source: 'invitation' | 'accepted_connection'): Observable<void> {
        return this.http.delete<void>(`${this.getApiRoute()}/received/${connectionId}`, this.noRetry())
            .pipe(tap(() => this.analytics.trackInvitationDeclined(source)));
    }

    private noteHistory(shares: readonly { history?: HistoryAccess }[] | null): void {
        if (carriesHistory(shares)) { this.historySeen = true; }
    }

    // A retried revoke after a late 5xx 404s, reporting failure on work that succeeded.
    private noRetry() {
        return { context: new HttpContext().set(SKIP_RETRY, true) };
    }
}
