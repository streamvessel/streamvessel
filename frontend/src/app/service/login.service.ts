import { Inject, Injectable, DOCUMENT } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, Observable, defer, firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { pkceChallenge } from '../utils/pkce-challenge';
import { noRetry } from '../interceptors/http-context-tokens';
import { SignInCancelled, WebAuthFlow } from './runtime/web-auth-flow';
import { backendBase, backendHostLabel, backendOriginPattern } from './backend-url';
import { AnalyticsService } from './analytics.service';
import type { LoginSource } from './login-source';
import { AuthTokenService } from './auth-token.service';
import { PackagedOriginAccessService } from './packaged-origin-access.service';
import { BACKEND_GRANT_REASON, ClientTokenResponse, HostGrantDeniedError, toStoredToken, usesClientToken } from './client-token';

export type LoginProvider = 'google' | 'github';

/** The server owns the client id, scopes, redirect URI and state — do not add any of them here. */
@Injectable({
    providedIn: 'root'
})
export class LoginService {
    /** Launches still out in the browser: a new one can start before the one it replaces has ended. */
    private launches = 0;
    /** The latest packaged sign-in not given up; an earlier one stops at its next step. */
    private attempt = 0;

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
        if (!usesClientToken()) {
            this.analytics.trackLogin(provider, source);
            this.document.location.replace(environment.backEndPrefix + '/oauth2/authorization/' + provider);
            // Eager: the page navigates away, so no subscription is left to carry it.
            return EMPTY;
        }
        return this.packagedLogin(provider, source);
    }

    /** A sign-in is waiting on the system browser, so `cancel` can still give it up. */
    get waitingForBrowser(): boolean {
        return this.launches > 0 && this.webAuthFlow.cancellable;
    }

    /**
     * Gives the sign-in up at whatever step it is, so it stores no token. Where the user closes a
     * window instead (the extension), it runs on to its end.
     */
    cancel(): void {
        if (this.webAuthFlow.cancellable) {
            this.attempt++;
        }
        this.webAuthFlow.cancel();
    }

    private packagedLogin(provider: LoginProvider, source: LoginSource): Observable<void> {
        return defer(async () => {
            const attempt = ++this.attempt;
            const stopIfGivenUp = () => {
                if (attempt !== this.attempt) {
                    throw new SignInCancelled();
                }
            };
            const granted = await this.origins.ensureOrigins(
                backendHostLabel(), [backendOriginPattern()], BACKEND_GRANT_REASON);
            if (!granted) {
                throw new HostGrantDeniedError(backendHostLabel());
            }

            const server = backendBase();
            const clientCallback = await this.webAuthFlow.prepareRedirectUri();
            const { code_verifier, code_challenge } = await pkceChallenge();
            stopIfGivenUp();
            const redirectUrl = await this.launch(this.authorizationUrl(provider, clientCallback, code_challenge));
            // The code and its verifier together are a sign-in: only the server that issued the code
            // may see them, and its token is of no use to the one picked since.
            if (backendBase() !== server) {
                throw new Error('The server changed during the sign-in');
            }

            const code = new URL(redirectUrl).searchParams.get('code');
            if (!code) {
                throw new Error('Sign-in returned no authorization code');
            }

            const response = await firstValueFrom(this.http.post<ClientTokenResponse>(
                server + '/auth/token/exchange',
                { code, codeVerifier: code_verifier },
                // The code is one-shot: the server claims it before comparing the verifier.
                noRetry()));

            stopIfGivenUp();
            await this.tokens.store(toStoredToken(response));
            this.analytics.trackLogin(provider, source);
        });
    }

    private async launch(authUrl: string): Promise<string> {
        this.launches++;
        try {
            return await firstValueFrom(this.webAuthFlow.launch(authUrl, true));
        } finally {
            this.launches--;
        }
    }

    private authorizationUrl(provider: LoginProvider, clientCallback: string, codeChallenge: string): string {
        const url = new URL(backendBase() + '/oauth2/authorization/' + provider);
        url.searchParams.set('client_callback', clientCallback);
        url.searchParams.set('code_challenge', codeChallenge);
        return url.toString();
    }
}
