import { Inject, Injectable, DOCUMENT } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, Observable, defer, firstValueFrom, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { pkceChallenge } from '../utils/pkce-challenge';
import { noRetry } from '../interceptors/http-context-tokens';
import { WebAuthFlow } from './runtime/web-auth-flow';
import { backendBase, backendHostLabel, backendOriginPattern } from './backend-url';
import { AnalyticsService } from './analytics.service';
import type { LoginSource } from './login-source';
import { AuthTokenService } from './auth-token.service';
import { PackagedOriginAccessService } from './packaged-origin-access.service';
import { BACKEND_GRANT_REASON, ClientTokenResponse, HostGrantDeniedError, toStoredToken, usesClientToken } from './client-token';
import { localOnlyClient } from './target';

export type LoginProvider = 'google' | 'github';

/** The server owns the client id, scopes, redirect URI and state — do not add any of them here. */
@Injectable({
    providedIn: 'root'
})
export class LoginService {

    constructor(
        private http: HttpClient,
        private webAuthFlow: WebAuthFlow,
        private origins: PackagedOriginAccessService,
        private tokens: AuthTokenService,
        private analytics: AnalyticsService,
        @Inject(DOCUMENT) private document: Document
    ) {
    }

    login(provider: LoginProvider = 'google', source: LoginSource): Observable<void> {
        if (!localOnlyClient()) {
            this.analytics.trackLogin(provider, source);
            this.document.location.replace(environment.backEndPrefix + '/oauth2/authorization/' + provider);
            // Eager: the page navigates away, so no subscription is left to carry it.
            return EMPTY;
        }
        if (!usesClientToken()) {
            // Desktop needs a main-process loopback. Without this it would reach
            // packagedLogin and throw out of DesktopWebAuthFlow instead.
            return throwError(() => new Error('Provider sign-in is not available on the desktop app'));
        }
        return this.packagedLogin(provider, source);
    }

    private packagedLogin(provider: LoginProvider, source: LoginSource): Observable<void> {
        return defer(async () => {
            const clientCallback = this.webAuthFlow.getRedirectUri();
            const granted = await this.origins.ensureOrigins(
                backendHostLabel(), [backendOriginPattern()], BACKEND_GRANT_REASON);
            if (!granted) {
                throw new HostGrantDeniedError(backendHostLabel());
            }

            const { code_verifier, code_challenge } = await pkceChallenge();
            const redirectUrl = await firstValueFrom(this.webAuthFlow.launch(
                this.authorizationUrl(provider, clientCallback, code_challenge), true));

            const code = new URL(redirectUrl).searchParams.get('code');
            if (!code) {
                throw new Error('Sign-in returned no authorization code');
            }

            const response = await firstValueFrom(this.http.post<ClientTokenResponse>(
                backendBase() + '/auth/token/exchange',
                { code, codeVerifier: code_verifier },
                // The code is one-shot: the server claims it before comparing the verifier.
                noRetry()));

            await this.tokens.store(toStoredToken(response));
            this.analytics.trackLogin(provider, source);
        });
    }

    private authorizationUrl(provider: LoginProvider, clientCallback: string, codeChallenge: string): string {
        const url = new URL(backendBase() + '/oauth2/authorization/' + provider);
        url.searchParams.set('client_callback', clientCallback);
        url.searchParams.set('code_challenge', codeChallenge);
        return url.toString();
    }
}
