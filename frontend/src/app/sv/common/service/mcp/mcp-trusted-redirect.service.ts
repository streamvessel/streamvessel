import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AbstractApiService } from '../abstract-api-service';
import { McpTrustedRedirectUri } from '../dto/McpTrustedRedirectUri';

/**
 * The redirect URIs the user trusts for their own MCP sign-ins, beyond the apps every account may
 * use (backend/docs/design-notes/mcp-oauth.md, Trusted redirect URIs). Adding and removing need the
 * web session: the server refuses a client token for both (403).
 */
@Injectable({ providedIn: 'root' })
export class McpTrustedRedirectService extends AbstractApiService {

    API_ROUTE = '/mcp/oauth/trusted-redirect-uris';

    /** The server's limit; past it adding answers 409. */
    static readonly MAX_PER_USER = 10;

    /** What to tell the user when adding failed, on both pages that add: the server's reason when it sent one. */
    static refusal(error: { status?: number; error?: { message?: string } } | null | undefined): string {
        const reason = error?.error?.message;
        if (error?.status === 409) {
            return reason || `You already trust ${McpTrustedRedirectService.MAX_PER_USER} app addresses. Remove one first.`;
        }
        if (error?.status === 400) {
            return reason || "This address can't be trusted. Use the app's https callback address with a plain host name.";
        }
        return "Couldn't add the address. Try again.";
    }

    constructor(http: HttpClient) {
        super(http);
    }

    list(): Observable<McpTrustedRedirectUri[]> {
        return this.http.get<McpTrustedRedirectUri[]>(this.getApiRoute());
    }

    /** 400 with a reason for a URI the server will not compare against; adding one already there answers it. */
    add(uri: string): Observable<McpTrustedRedirectUri> {
        return this.http.post<McpTrustedRedirectUri>(this.getApiRoute(), { uri });
    }

    /** Also disconnects every app approved through the URI. 404 when it is already gone. */
    remove(id: string): Observable<void> {
        return this.http.delete<void>(`${this.getApiRoute()}/${encodeURIComponent(id)}`);
    }
}
