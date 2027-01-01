import { Component, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from '../../../../route-constants';
import { HttpErrorResponse } from '@angular/common/http';
import { LoginProvider, LoginService } from "../../../../service/login.service";
import { HostGrantDeniedError } from '../../../../service/client-token';
import { SignInCancelled } from '../../../../service/runtime/web-auth-flow';
import { ButtonModule } from "primeng/button";
import { RippleModule } from "primeng/ripple";
import { EmailLoginComponent } from './email-login/email-login.component';
import { ServerAddressComponent } from './server-address/server-address.component';
import { serverChangeable } from '../../../../service/target';
import { SignInMethods, signInMethods, signInMode } from '../../../../service/sign-in-methods';
import { SignInMode } from '../../../../service/server-config/server-config';
import { BrandingService } from '../../../../service/server-config/branding.service';
import { Branding } from '../../../../service/server-config/branding';
import { ConsoleSignInHostComponent } from './console-sign-in-host/console-sign-in-host.component';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { RuntimeInfo } from '../../../../service/runtime/runtime-info';
import { backendOrigin } from '../../../../service/backend-url';
import { AuthService } from '../../../../service/auth.service';
import { leadsToAiApp } from '../../service/mcp/mcp-routes';
import type { LoginSource } from '../../../../service/login-source';


@Component({
    selector: 'app-login',
    imports: [ButtonModule, RippleModule, EmailLoginComponent, ServerAddressComponent, ConsoleSignInHostComponent],
    templateUrl: './login.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styles: [`
        :host ::ng-deep .pi-eye,
        :host ::ng-deep .pi-eye-slash {
            transform:scale(1.6);
            margin-right: 1rem;
            color: var(--primary-color) !important;
        }
    `]
})
export class LoginComponent {

    /** Packaged apps show the server they sign in to, and let the user pick another. */
    readonly showServer = serverChangeable();

    /** The server the sign-in below talks to; the template rebuilds that part when it changes. */
    get server(): string {
        return backendOrigin();
    }

    /** Read per change detection: picking another server can take Google and GitHub away. */
    get methods(): SignInMethods {
        return signInMethods(this.serverFeatures, this.runtime);
    }

    /**
     * Which sign-in page this server has. `console-session` and `none` are a provider's dedicated
     * install, whose users come from the provider's console (`ConsoleSignInHostComponent`).
     */
    get mode(): SignInMode {
        return signInMode(this.serverFeatures);
    }

    /** A provider's name, logo and console link; null everywhere else. */
    get branding(): Branding | null {
        return this.brandingService.branding;
    }

    /** The browser could not load the provider's logo: the name shows in its place. */
    logoFailed(url: string): void {
        this.brandingService.logoFailed(url);
    }

    get showProviderButtons(): boolean {
        const methods = this.methods;
        return methods.google || methods.github;
    }

    providerError = '';
    /** Why a console sign-in was refused: the server's `signInError` code, beside `error=sign_in_failed`. */
    consoleRefusal: string | null = null;
    signingIn = false;

    /** Desktop signs in in the system browser, which cannot say its tab was closed: the page says
     *  where to go on, and offers the way back. */
    get waitingForBrowser(): boolean {
        return this.loginService.waitingForBrowser;
    }

    /** Captured once on arrival: the prompt the user actually clicked to get here. */
    readonly source: LoginSource;
    /** Whether the sign-in leads back to the MCP page or an AI app's consent screen, so the
     *  page can say so: a user following an app's setup guide otherwise lands on a bare form. */
    readonly forAiApp: boolean;

    constructor(
        private loginService: LoginService,
        private router: Router,
        private destroyRef: DestroyRef,
        private authService: AuthService,
        private runtime: RuntimeInfo,
        private serverFeatures: ServerFeatures,
        private brandingService: BrandingService,
        route: ActivatedRoute,
    ) {
        // A browser tab finished later would replace the account signed in to since, or sign in a
        // user who chose to go on without one.
        destroyRef.onDestroy(() => loginService.cancel());
        this.source = this.authService.peekLoginSource();
        this.forAiApp = leadsToAiApp(this.authService.peekSavedRequestPath());
        // the server sends a Google or GitHub sign-in that failed on its way back here. Shown once:
        // the parameter is dropped so a reload or a bookmark does not report it again.
        if (route.snapshot.queryParamMap.get('error') === 'sign_in_failed') {
            this.providerError = SIGN_IN_FAILED;
            this.consoleRefusal = route.snapshot.queryParamMap.get('signInError');
            void this.router.navigate([], {
                relativeTo: route,
                queryParams: { error: null, signInError: null },
                queryParamsHandling: 'merge',
                replaceUrl: true,
            });
        }
    }

    signIn(provider: LoginProvider): void {
        if (this.signingIn) {
            return;
        }
        this.signingIn = true;
        this.providerError = '';

        this.loginService.login(provider, this.source)
            // Stops a sign-in that finishes after the user left /login from navigating or reporting.
            // The extension's still stores its token; the desktop app's was given up on leaving.
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                // Only the packaged flow emits; web redirects.
                next: () => void this.router.navigate([AFTER_LOGIN_AND_REGISTRATION_PATH]),
                error: (error: unknown) => {
                    this.signingIn = false;
                    this.providerError = providerSignInMessage(error);
                },
                complete: () => this.signingIn = false,
            });
    }

    cancelSignIn(): void {
        this.loginService.cancel();
    }
}

const SIGN_IN_FAILED = 'Sign in didn\'t complete. Please try again.';

function providerSignInMessage(error: unknown): string {
    if (error instanceof SignInCancelled) {
        return '';
    }
    if (error instanceof HostGrantDeniedError) {
        return `Allow access to ${error.host} to sign in.`;
    }
    if (error instanceof HttpErrorResponse && error.status === 429) {
        return 'Too many attempts. Please wait a minute.';
    }
    return SIGN_IN_FAILED;
}
