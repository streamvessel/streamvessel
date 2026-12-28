import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { catchError, defer, map, Observable, of, switchMap, throwError, timer } from 'rxjs';
import { environment } from '../../../../../environments/environment';
import { HostPermissions } from '../../../../service/runtime/host-permissions';
import { noRetry } from '../../../../interceptors/http-context-tokens';
import { UnsupportedOnTarget } from '../../service/dto/unsupported-on-target';
import { AuthorizationDeclined, DeviceCode, DeviceCodeExpired, GitHubToken } from './github-device-code';
import { chromeExtension, targetName } from '../../../../service/target';

export const GITHUB_DEVICE_CODE_URL = 'https://github.com/login/device/code';
export const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** RFC 8628 lengthens the wait on slow_down whether or not a new interval arrives. */
const SLOW_DOWN_STEP_MS = 5_000;

/** Asked for together: the sign-in pages are on github.com and everything after is on
 *  api.github.com, so granting one alone leaves the connection half-working. */
export const GITHUB_HOSTS = ['https://github.com/*', 'https://api.github.com/*'];

/** Both endpoints report a refusal as 200 with this body, never as an HTTP error. */
interface GitHubError {
    error?: string;
    error_description?: string;
}

interface DeviceCodeResponse extends GitHubError {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
}

interface TokenResponse extends GitHubError {
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
    refresh_token_expires_in?: number;
    /** Present on slow_down, and larger than the one we were using. */
    interval?: number;
}

/**
 * Device flow: no client secret, and no Stream Vessel account. Extension only: there a host
 * grant takes the github.com fetches out of CORS. The web has no such grant, so CORS blocks
 * them, and the desktop is not wired for GitHub (its flag is off). Both are refused here
 * rather than left to fail opaquely.
 */
@Injectable({ providedIn: 'root' })
export class GitHubAuthService {

    constructor(private http: HttpClient,
                private hostPermissions: HostPermissions) {
    }

    /** MUST be called from the click handler: Chrome refuses optional permissions
     *  outside a user gesture. */
    requestHostAccess(): Promise<boolean> {
        return this.hostPermissions.request(GITHUB_HOSTS);
    }

    hasHostAccess(): Promise<boolean> {
        return this.hostPermissions.contains(GITHUB_HOSTS);
    }

    startDeviceFlow(): Observable<DeviceCode> {
        return defer(() => {
            if (!chromeExtension()) {
                return throwError(() => new UnsupportedOnTarget(
                    'GitHub sign-in', targetName()));
            }
            const clientId = environment.github?.clientId;
            if (!clientId) {
                return throwError(() => new Error('GitHub is not configured in this build'));
            }
            return this.http.post<DeviceCodeResponse>(
                GITHUB_DEVICE_CODE_URL,
                new HttpParams({ fromObject: { client_id: clientId } }),
                { headers: JSON_HEADERS, ...noRetry() },
            ).pipe(map(r => {
                if (!r.device_code || !r.user_code) {
                    throw new Error(refusal(r));
                }
                return {
                    userCode: r.user_code,
                    verificationUri: r.verification_uri,
                    deviceCode: r.device_code,
                    intervalMs: r.interval * 1000,
                    expiresInMs: r.expires_in * 1000,
                };
            }));
        });
    }

    /** Emits the token once and completes. Errors with AuthorizationDeclined when the
     *  user refuses, and DeviceCodeExpired when the code runs out. */
    awaitAuthorization(code: DeviceCode): Observable<GitHubToken> {
        return defer(() => this.poll(code, code.intervalMs, code.expiresInMs));
    }

    // Time is counted off our own polls rather than a clock: the interval is the only
    // elapsed time that matters here, and GitHub's own expired_token is the backstop.
    private poll(code: DeviceCode, intervalMs: number, remainingMs: number): Observable<GitHubToken> {
        if (remainingMs < intervalMs) {
            return throwError(() => new DeviceCodeExpired());
        }
        const left = remainingMs - intervalMs;
        return timer(intervalMs).pipe(
            switchMap(() => this.exchange(code)),
            switchMap(r => {
                if (r.access_token) {
                    return of({
                        accessToken: r.access_token,
                        expiresInMs: ms(r.expires_in),
                        refreshToken: r.refresh_token,
                        refreshTokenExpiresInMs: ms(r.refresh_token_expires_in),
                    });
                }
                switch (r.error) {
                    case 'authorization_pending':
                        return this.poll(code, intervalMs, left);
                    case 'slow_down':
                        return this.poll(code, ms(r.interval) ?? intervalMs + SLOW_DOWN_STEP_MS, left);
                    case 'access_denied':
                        return throwError(() => new AuthorizationDeclined());
                    case 'expired_token':
                        return throwError(() => new DeviceCodeExpired());
                    default:
                        return throwError(() => new Error(refusal(r)));
                }
            }),
        );
    }

    private exchange(code: DeviceCode): Observable<TokenResponse> {
        return this.http.post<TokenResponse>(
            GITHUB_TOKEN_URL,
            new HttpParams({ fromObject: {
                client_id: environment.github?.clientId,
                device_code: code.deviceCode,
                grant_type: DEVICE_GRANT,
            } }),
            { headers: JSON_HEADERS, ...noRetry() },
            // GitHub reports every refusal as 200, so a transport failure means only
            // "still don't know". Ending a sign-in the user is part-way through over one
            // blip would be worse than waiting; the code's own expiry still bounds it.
        ).pipe(catchError(() => of<TokenResponse>({ error: 'authorization_pending' })));
    }
}

// Accept is safelisted and the body stays form-encoded, so the request is CORS-simple
// and never preflights — which matters because github.com would refuse a preflight.
const JSON_HEADERS = new HttpHeaders({ Accept: 'application/json' });

function ms(seconds?: number): number | undefined {
    return seconds === undefined ? undefined : seconds * 1000;
}

function refusal(r: GitHubError): string {
    return `GitHub refused the sign-in: ${r.error_description ?? r.error ?? 'no reason given'}`;
}
