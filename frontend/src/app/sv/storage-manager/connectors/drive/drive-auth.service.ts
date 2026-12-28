import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { catchError, defer, forkJoin, map, Observable, of, shareReplay, switchMap, tap, throwError } from 'rxjs';
import { WebAuthFlow } from '../../../../service/runtime/web-auth-flow';
import { HostPermissions } from '../../../../service/runtime/host-permissions';
import { environment } from '../../../../../environments/environment';
import { noRetry } from '../../../../interceptors/http-context-tokens';
import { DriveDestination, GrantCancelled } from './drive-destination';
import { DriveFile } from './drive-file';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

const AUTH_URI = 'https://accounts.google.com/o/oauth2/auth';
// The picker is only verified on v2. token() stays on the endpoint that shipped.
const AUTH_URI_V2 = 'https://accounts.google.com/o/oauth2/v2/auth';
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,size,mimeType';
const DRIVE_API_ORIGIN = 'https://www.googleapis.com/*';
const EXPIRY_SKEW_MS = 60_000;

interface CachedToken {
    token: string;
    expiresAt: number;
}

/** Drive sends size as a decimal string, and omits it entirely for a Google Doc. */
interface DriveFileResponse {
    id: string;
    name: string;
    mimeType: string;
    size?: string;
}

/**
 * Implicit flow through chrome.identity: no refresh token is issued, so the token
 * lives in memory only.
 */
@Injectable({ providedIn: 'root' })
export class DriveAuthService {

    private cached: CachedToken | null = null;
    /** Chrome refuses overlapping interactive flows, so concurrent callers share one. */
    private acquiring: Observable<string> | null = null;

    constructor(private webAuthFlow: WebAuthFlow,
                private hostPermissions: HostPermissions,
                private http: HttpClient) {
    }

    // defer so nothing launches until something subscribes, and so a target whose
    // WebAuthFlow throws reports it as an error notification rather than synchronously.
    token(): Observable<string> {
        return defer(() => {
            if (this.cached && this.cached.expiresAt > Date.now() + EXPIRY_SKEW_MS) {
                return of(this.cached.token);
            }
            if (this.acquiring) {
                return this.acquiring;
            }
            const clientId = environment.google?.driveClientId;
            if (!clientId) {
                return throwError(() => new Error('Google Drive is not configured in this build'));
            }
            this.acquiring = this.acquire(clientId, false).pipe(
                catchError(() => this.acquire(clientId, true)),
                tap({ next: () => this.acquiring = null, error: () => this.acquiring = null }),
                shareReplay(1),
            );
            return this.acquiring;
        });
    }

    /** MUST be called from the click handler: Chrome refuses optional permissions
     *  outside a user gesture. */
    requestDriveAccess(): Promise<boolean> {
        return this.hostPermissions.request([DRIVE_API_ORIGIN]);
    }

    /** Opens Google's own picker inside the consent flow and names what came back. */
    pickDestinations(): Observable<DriveDestination[]> {
        return this.pick(true).pipe(switchMap(ids => this.describeFolders(ids)));
    }

    /** File ids only. A granted folder cannot be listed, so folders are not offered. */
    pickFiles(): Observable<string[]> {
        return this.pick(false);
    }

    private pick(folders: boolean): Observable<string[]> {
        return defer(() => {
            const clientId = environment.google?.driveClientId;
            if (!clientId) {
                return throwError(() => new Error('Google Drive is not configured in this build'));
            }
            const state = crypto.randomUUID();
            return this.webAuthFlow.launch(this.pickUrl(clientId, state, folders), true).pipe(
                catchError(error => throwError(() => DriveAuthService.cancelled(error)
                    ? new GrantCancelled((error as Error).message)
                    : error)),
                map(redirectUrl => this.readPick(redirectUrl, state)),
            );
        });
    }

    /** Confirms a remembered folder is still granted, and refreshes its name. */
    describeDestination(id: string): Observable<DriveDestination> {
        return this.describeFolders([id]).pipe(map(found => found[0]));
    }

    /** Drive answered 401: the token died before its stated expiry. Drops an acquisition
     *  already in flight too, or callers would be handed the very token being replaced. */
    invalidate(): void {
        this.cached = null;
        this.acquiring = null;
    }

    private acquire(clientId: string, interactive: boolean): Observable<string> {
        const state = crypto.randomUUID();
        return this.webAuthFlow.launch(this.authUrl(clientId, state, interactive), interactive).pipe(
            map(redirectUrl => {
                this.cached = this.readToken(redirectUrl, state);
                return this.cached.token;
            }),
        );
    }

    // chrome.identity reports a closed window only through lastError's message.
    private static cancelled(error: unknown): boolean {
        return /did not approve|closed without a result/i.test((error as Error)?.message ?? '');
    }

    private pickUrl(clientId: string, state: string, folders: boolean): string {
        const url = new URL(AUTH_URI_V2);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('redirect_uri', this.webAuthFlow.getRedirectUri('oauth2'));
        url.searchParams.set('response_type', 'token');
        url.searchParams.set('scope', DRIVE_SCOPE);
        url.searchParams.set('state', state);
        // Measured 2026-09-05: without this Google reuses the existing grant silently
        // and returns a token with no picker at all.
        url.searchParams.set('prompt', 'consent');
        url.searchParams.set('trigger_onepick', 'true');
        url.searchParams.set('allow_folder_selection', String(folders));
        url.searchParams.set('allow_multiple', 'true');
        if (folders) {
            url.searchParams.set('mimetypes', FOLDER_MIME);
        }
        return url.toString();
    }

    private readPick(redirectUrl: string, sentState: string): string[] {
        const params = DriveAuthService.verifiedParams(redirectUrl, sentState);
        const error = params.get('error');
        if (error === 'access_denied') {
            throw new GrantCancelled(error);
        }
        if (error) {
            throw new Error(`Google refused the Drive authorization: ${error}`);
        }
        const ids = (params.get('picked_file_ids') ?? '')
            .split(',').map(id => id.trim()).filter(Boolean);
        if (!ids.length) {
            throw new Error('Google returned no selection');
        }
        const token = params.get('access_token');
        const scope = params.get('scope');
        if (token && scope !== null && !scope.split(' ').includes(DRIVE_SCOPE)) {
            throw new Error('Google did not grant Drive access');
        }
        const expiresIn = params.get('expires_in');
        // Only with both: Number(null) * 1000 is 0, which the cache reads as expired.
        if (token && expiresIn) {
            this.cached = { token, expiresAt: Date.now() + Number(expiresIn) * 1000 };
        }
        return ids;
    }

    /** One file at a time, so a caller importing several can lose one without losing
     *  the batch. */
    describeFile(id: string): Observable<DriveFile> {
        return this.token().pipe(
            switchMap(token => this.http.get<DriveFileResponse>(
                `${FILES_URL}/${encodeURIComponent(id)}?fields=${FILE_FIELDS}&supportsAllDrives=true`,
                { headers: { Authorization: `Bearer ${token}` }, ...noRetry() })),
            map(response => ({
                id: response.id,
                name: response.name,
                mimeType: response.mimeType,
                size: response.size === undefined ? undefined : Number(response.size),
            })),
            catchError((error: HttpErrorResponse) => {
                // This runs before any transfer, so it is the call that meets a token revoked
                // early. Without it the connector's own latch never gets a turn and the dead
                // token stays cached until it lapses.
                if (error.status === 401) {
                    this.invalidate();
                }
                return throwError(() => error);
            }),
        );
    }

    /**
     * Safe only because readPick throws on an empty list: forkJoin([]) never emits.
     * Narrowed to id and name: destinations are persisted and compared whole.
     */
    private describeFolders(ids: string[]): Observable<DriveDestination[]> {
        return forkJoin(ids.map(folderId => this.describeFile(folderId).pipe(
            map(({ id, name }) => ({ id, name })))));
    }

    private authUrl(clientId: string, state: string, interactive: boolean): string {
        const url = new URL(AUTH_URI);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('redirect_uri', this.webAuthFlow.getRedirectUri('oauth2'));
        url.searchParams.set('response_type', 'token');
        url.searchParams.set('scope', DRIVE_SCOPE);
        url.searchParams.set('state', state);
        if (!interactive) {
            url.searchParams.set('prompt', 'none');
        }
        return url.toString();
    }

    /** PKCE is gone, so state is the only CSRF defence left. Shared so there is one such
     *  check rather than one per flow. */
    private static verifiedParams(redirectUrl: string, sentState: string): URLSearchParams {
        const params = new URLSearchParams(new URL(redirectUrl).hash.slice(1));
        if (params.get('state') !== sentState) {
            throw new Error('Google returned an unexpected state value');
        }
        return params;
    }

    private readToken(redirectUrl: string, sentState: string): CachedToken {
        const params = DriveAuthService.verifiedParams(redirectUrl, sentState);
        const error = params.get('error');
        if (error) {
            throw new Error(`Google refused the Drive authorization: ${error}`);
        }
        const token = params.get('access_token');
        if (!token) {
            throw new Error('Google returned no access token');
        }
        const scope = params.get('scope');
        if (scope !== null && !scope.split(' ').includes(DRIVE_SCOPE)) {
            throw new Error('Google did not grant Drive access');
        }
        return { token, expiresAt: Date.now() + Number(params.get('expires_in')) * 1000 };
    }
}
