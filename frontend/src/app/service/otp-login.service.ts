import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { from, Observable, throwError } from 'rxjs';
import { map, switchMap, tap } from 'rxjs/operators';
import { backendBase, backendHostLabel, backendOriginPattern } from './backend-url';
import { noRetry } from '../interceptors/http-context-tokens';
import { AnalyticsService } from './analytics.service';
import type { LoginSource } from './login-source';
import { PackagedOriginAccessService } from './packaged-origin-access.service';
import { AuthTokenService } from './auth-token.service';
import { BACKEND_GRANT_REASON, ClientTokenResponse, HostGrantDeniedError, toStoredToken, usesClientToken } from './client-token';

/**
 * Passwordless email login. Owns the three OTP POSTs and nothing else —
 * no routing, no view state.
 *
 * The URLs stay relative in web builds, which is what lets Angular's built-in XSRF
 * interceptor attach `X-XSRF-TOKEN`. These endpoints are `permitAll()` but deliberately
 * NOT CSRF-exempt: exempting them would open login CSRF, where an attacker silently
 * signs a victim into the attacker's account. A missing token is a 403, not a 401.
 *
 * A packaged build has no route to a CSRF token at all — `DISABLE_CSRF` short-circuits
 * `CsrfInterceptor` and `ExtensionCookieAccessor.get()` always returns null — so it calls
 * the CSRF-exempt `/auth/token/otp` family instead, which delegates to the same backend
 * `LoginChallengeService` and so keeps every per-email, per-IP and per-day rate ceiling.
 */
@Injectable({ providedIn: 'root' })
export class OtpLoginService {

    constructor(
        private http: HttpClient,
        private analytics: AnalyticsService,
        private origins: PackagedOriginAccessService,
        private tokens: AuthTokenService,
    ) {
    }

    request(email: string): Observable<void> {
        if (!usesClientToken()) {
            return this.http.post<void>(this.otpRoute() + '/request', { email }, noRetry());
        }
        // The grant must exist before the first call: the bundle is not served
        // from the backend origin, so without it the request never leaves.
        return from(this.origins.ensureOrigins(backendHostLabel(), [backendOriginPattern()], BACKEND_GRANT_REASON)).pipe(
            switchMap(granted => granted
                ? this.http.post<void>(backendBase() + '/auth/token/otp/request', { email }, noRetry())
                : throwError(() => new HostGrantDeniedError(backendHostLabel()))),
        );
    }

    verifyCode(email: string, code: string, source: LoginSource): Observable<void> {
        if (!usesClientToken()) {
            return this.http.post<void>(this.otpRoute() + '/verify', { email, code }, noRetry())
                .pipe(tap(() => this.analytics.trackLogin('email', source)));
        }
        return this.http.post<ClientTokenResponse>(backendBase() + '/auth/token/otp', { email, code }, noRetry())
            .pipe(
                switchMap(response => this.tokens.store(toStoredToken(response))),
                tap(() => this.analytics.trackLogin('email', source)),
                map(() => undefined),
            );
    }

    /** Web-only: a magic link opens a browser tab, which cannot reach the extension. */
    verifyLink(token: string, source: LoginSource): Observable<void> {
        return this.http.post<void>(this.otpRoute() + '/verify-link', { token }, noRetry())
            .pipe(tap(() => this.analytics.trackLogin('email', source)));
    }

    /** A method, not a field: specs flip the target at runtime. */
    private otpRoute(): string {
        return backendBase() + '/auth/otp';
    }
}
