import { Injectable } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { BehaviorSubject, Observable, Subject, concat, of } from 'rxjs';
import { catchError, filter, shareReplay, switchMap, tap } from 'rxjs/operators';
import { AbstractApiService } from '../abstract-api-service';
import { AnalyticsService, McpTokenSource } from '../../../../service/analytics.service';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { McpToken, McpTokenScope } from '../dto/McpToken';
import { presetOf } from './mcp-file-permissions';
import { CreateMcpTokenRequest } from '../dto/CreateMcpTokenRequest';
import { CreatedMcpToken } from '../dto/CreatedMcpToken';

/** Why the server refused to add or remove a place on a key, from its `errorCode`. */
export type TokenPlaceRefusal = 'LastTokenScope' | 'TokenUnscoped' | 'TokenScopeDuplicate';

@Injectable({ providedIn: 'root' })
export class McpTokenService extends AbstractApiService {

    API_ROUTE = '/mcp/tokens';

    private readonly revoked = new Subject<string>();
    /** Emits a token's id after it is revoked (the server also deletes its automations). */
    readonly revoked$: Observable<string> = this.revoked.asObservable();

    private readonly created = new Subject<CreatedMcpToken>();
    /** Emits each key after it is created, from any page. */
    readonly created$: Observable<CreatedMcpToken> = this.created.asObservable();

    private readonly reload = new BehaviorSubject<void>(undefined);
    /**
     * The user's keys and connected apps, read again on `refresh()` (the Share dialog asks on every
     * open) and after a create, a revoke or a change of places made through this service. While a
     * read is out nothing is replayed, so a view never draws the list it is replacing, which may
     * be another account's. A failed read is an empty list, so a view that only decorates itself
     * with keys still draws.
     */
    readonly tokens$: Observable<McpToken[]> = this.reload.pipe(
        switchMap(() => concat(of(null), this.list().pipe(catchError(() => of([] as McpToken[]))))),
        shareReplay({ bufferSize: 1, refCount: false }),
        filter((tokens): tokens is McpToken[] => tokens !== null));

    constructor(http: HttpClient, private analytics: AnalyticsService) {
        super(http);
    }

    list(): Observable<McpToken[]> {
        return this.http.get<McpToken[]>(this.getApiRoute());
    }

    /** Reads the list again for every subscriber of `tokens$`. */
    refresh(): void {
        this.reload.next();
    }

    create(request: CreateMcpTokenRequest, source?: McpTokenSource): Observable<CreatedMcpToken> {
        return this.http.post<CreatedMcpToken>(this.getApiRoute(), request, this.noRetry())
            .pipe(tap(created => {
                const preset = presetOf(request.filePermissions) ?? 'custom';
                const scoped = !!request.scopes?.length;
                if (source) {
                    this.analytics.trackMcpTokenCreate(preset, scoped, source);
                } else {
                    this.analytics.trackMcpTokenCreate(preset, scoped);
                }
                this.created.next(created);
                this.refresh();
            }));
    }

    revoke(tokenId: string): Observable<void> {
        return this.http.delete<void>(`${this.getApiRoute()}/${tokenId}`, this.noRetry())
            .pipe(tap(() => {
                this.analytics.trackMcpTokenRevoke();
                this.revoked.next(tokenId);
                this.refresh();
            }));
    }

    /** Adds a place to a key or app limited to places. Answers the token as it now is. */
    addScope(tokenId: string, scope: McpTokenScope): Observable<McpToken> {
        const { connectionId, bucket, keyPrefix } = scope;
        const body = { connectionId, ...(bucket ? { bucket } : {}), ...(keyPrefix ? { keyPrefix } : {}) };
        return this.http.post<McpToken>(`${this.getApiRoute()}/${tokenId}/scopes`, body, this.noRetry())
            .pipe(tap(() => this.refresh()));
    }

    /** Takes one place off a key or app. The server refuses its last one (`LastTokenScope`). */
    removeScope(tokenId: string, scopeId: string): Observable<McpToken> {
        return this.http.delete<McpToken>(`${this.getApiRoute()}/${tokenId}/scopes/${scopeId}`, this.noRetry())
            .pipe(tap(() => this.refresh()));
    }

    /** The refusal the server named, or null for any other failure. */
    static placeRefusal(error: { status?: number; error?: { errorCode?: string } } | null | undefined): TokenPlaceRefusal | null {
        const code = error?.status === 409 ? error.error?.errorCode : undefined;
        return code === 'LastTokenScope' || code === 'TokenUnscoped' || code === 'TokenScopeDuplicate' ? code : null;
    }

    // A retried mint after a late 5xx would create duplicate tokens.
    private noRetry() {
        return { context: new HttpContext().set(SKIP_RETRY, true) };
    }
}
