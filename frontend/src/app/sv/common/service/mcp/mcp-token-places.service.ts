import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, catchError, of, throwError } from 'rxjs';
import { AbstractApiService } from '../abstract-api-service';
import { FilePermission, McpTokenKind, McpTokenScope } from '../dto/McpToken';

/**
 * Mirrors the server's answer to GET /api/mcp/tokens/on-my-connections: an active key or app of
 * another user that names at least one place on a connection the caller owns. `scopes` lists only
 * those places. Read-only: the owner cuts it off by revoking the share it rides on.
 */
export interface McpTokenOnMyConnection {
    tokenId: string;
    /** Null for an account with no email (an identity provider's user). */
    holderEmail: string | null;
    name: string;
    kind: McpTokenKind;
    filePermissions: FilePermission[];
    expiresAt: string | null;
    lastUsedAt: string | null;
    scopes: McpTokenScope[];
}

/** Where keys and apps reach, as the owner of the connections sees it. */
@Injectable({ providedIn: 'root' })
export class McpTokenPlacesService extends AbstractApiService {

    API_ROUTE = '/mcp/tokens';

    constructor(http: HttpClient) {
        super(http);
    }

    /** Others' keys and apps on the caller's connections. A backend without the route (404) has none to show. */
    onMyConnections(): Observable<McpTokenOnMyConnection[]> {
        return this.http.get<McpTokenOnMyConnection[]>(`${this.getApiRoute()}/on-my-connections`).pipe(
            catchError((error: HttpErrorResponse) => error?.status === 404 ? of([]) : throwError(() => error)));
    }
}
