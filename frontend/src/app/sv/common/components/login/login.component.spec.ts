import type { Mock, MockedObject } from 'vitest';
import { Component, Input, NO_ERRORS_SCHEMA, Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { HttpErrorResponse, provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { EMPTY, NEVER, of, Subject, throwError } from 'rxjs';
import { LoginComponent } from './login.component';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from '../../../../route-constants';
import { LoginService } from '../../../../service/login.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { HostPermissions } from '../../../../service/runtime/host-permissions';
import { HostGrantPrompter } from '../../../storage-manager/service/host-grant-prompter';
import { SignInCancelled } from '../../../../service/runtime/web-auth-flow';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { AuthService } from '../../../../service/auth.service';
import { environment } from '../../../../../environments/environment';
import { useChosenServer } from '../../../../service/backend-url';
import { RuntimeInfo } from '../../../../service/runtime/runtime-info';
import { COMMUNITY_EXTENSION_ID } from '../../../../service/provider-sign-in';
import { ServerConfigStateService } from '../../../../service/server-config/server-config-state.service';
import { configServing, dedicatedInstall } from '../../../../service/server-config/server-features.testing';
import { BrandingService } from '../../../../service/server-config/branding.service';
import { Branding } from '../../../../service/server-config/branding';
import { CONSOLE_SIGN_IN_PAGE, ConsoleSignInInputs } from '../../../../extension-points/console-sign-in-page';
import { ConsoleSignInHostComponent } from './console-sign-in-host/console-sign-in-host.component';
import { spyObj } from '../../../../../testing/spy-obj';
import type { SignInMode } from '../../../../service/server-config/server-config';

const ACME: Branding = {
    name: 'Acme Cloud', logoUrl: 'https://acme.example/logo.svg', primary: null, accent: null, consoleUrl: null,
};

/** A contributed sign-in page, as the login page draws it. */
@Component({ selector: 'app-console-page-stub', template: '' })
class ConsolePageStub implements ConsoleSignInInputs {
    @Input() mode!: SignInMode;
    @Input() branding!: Branding | null;
    @Input() failed!: boolean;
    @Input() refusal!: string | null;
}

describe('LoginComponent', () => {
    let component: LoginComponent;
    let fixture: ComponentFixture<LoginComponent>;
    let loginService: MockedObject<LoginService>;
    let router: MockedObject<Router>;
    let authService: MockedObject<AuthService>;
    let originalTarget: string;
    let queryParams: Record<string, string>;
    let clientId: string | undefined;
    let branding: { branding: Branding | null; logoFailed: Mock };
    let consolePage: (() => Promise<Type<unknown>>) | null;

    beforeEach(() => {
        originalTarget = environment.target;
        loginService = spyObj<LoginService>('LoginService', ['login', 'cancel']);
        loginService.login.mockReturnValue(EMPTY);
        router = spyObj<Router>('Router', ['navigate', 'navigateByUrl']);
        authService = spyObj<AuthService>('AuthService', ['saveRequestPath', 'peekLoginSource', 'peekSavedRequestPath']);
        authService.peekLoginSource.mockReturnValue('direct');
        authService.peekSavedRequestPath.mockReturnValue(null);
        queryParams = {};
        clientId = undefined;
        branding = { branding: null, logoFailed: vi.fn() };
        consolePage = null;

        TestBed.configureTestingModule({
            imports: [LoginComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                { provide: LoginService, useValue: loginService },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackLogin']) },
                { provide: Router, useValue: router },
                { provide: AuthService, useValue: authService },
                { provide: ActivatedRoute, useFactory: () => ({ snapshot: { queryParamMap: convertToParamMap(queryParams) } }) },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: HostPermissions, useValue: spyObj<HostPermissions>('HostPermissions', ['contains', 'request']) },
                { provide: HostGrantPrompter, useValue: spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt']) },
                { provide: RuntimeInfo, useValue: { getClientId: () => clientId } },
                { provide: BrandingService, useFactory: () => branding },
                { provide: CONSOLE_SIGN_IN_PAGE, useFactory: () => consolePage },
            ]
        });
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    function createComponent(): void {
        fixture = TestBed.createComponent(LoginComponent);
        component = fixture.componentInstance;
    }

    it('says the sign-in did not complete when the server sends a failed callback back here', () => {
        queryParams = { error: 'sign_in_failed' };
        createComponent();
        fixture.detectChanges();

        const error = fixture.debugElement.query(By.css('[data-testid="login-provider-error"]'));
        expect(error.nativeElement.textContent).toContain('Sign in didn\'t complete. Please try again.');
        expect(router.navigate).toHaveBeenCalledTimes(1);
        expect(router.navigate).toHaveBeenCalledWith([], expect.objectContaining({
            queryParams: { error: null, signInError: null }, replaceUrl: true,
        }));
    });

    it('says the sign-in is for an AI app when it leads back to the MCP page', () => {
        authService.peekSavedRequestPath.mockReturnValue('/mcp');
        createComponent();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="login-purpose"]')?.textContent)
            .toContain('Sign in to connect your AI app');
    });

    it('keeps the plain heading for any other page, even one whose name starts the same', () => {
        authService.peekSavedRequestPath.mockReturnValue('/mcpx');
        createComponent();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="login-purpose"]')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('Sign in to continue');
    });

    it('shows no error on an ordinary visit', () => {
        createComponent();
        fixture.detectChanges();

        expect(fixture.debugElement.query(By.css('[data-testid="login-provider-error"]'))).toBeNull();
        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('routes each provider button to the service', () => {
        createComponent();
        fixture.detectChanges();

        const github = fixture.debugElement.query(By.css('[data-testid="login-github"]'));
        expect(github.nativeElement.textContent).toContain('Sign in with GitHub');

        fixture.debugElement.query(By.css('[data-testid="login-google"]')).nativeElement.click();
        // The second click lands only because EMPTY completes synchronously and
        // releases the re-entrancy guard.
        github.nativeElement.click();

        expect(vi.mocked(loginService.login).mock.calls).toEqual([['google', 'direct'], ['github', 'direct']]);
    });

    it('forwards whichever source this browser last saved, not the default', () => {
        authService.peekLoginSource.mockReturnValue('mcp');
        createComponent();
        fixture.detectChanges();

        fixture.debugElement.query(By.css('[data-testid="login-google"]')).nativeElement.click();

        expect(loginService.login).toHaveBeenCalledWith('google', 'mcp');
    });

    describe('a storage provider\'s dedicated install', () => {

        const query = (selector: string) => fixture.debugElement.query(By.css(selector));

        /** Renders the login page, and the contributed page once it has loaded. */
        async function render(): Promise<void> {
            createComponent();
            fixture.detectChanges();
            await fixture.whenStable();
            fixture.detectChanges();
        }

        function expectNoStreamVesselSignIn(): void {
            expect(query('[data-testid="login-google"]')).toBeNull();
            expect(query('[data-testid="login-github"]')).toBeNull();
            expect(query('app-email-login')).toBeNull();
        }

        beforeEach(() => {
            environment.target = 'web';
            consolePage = () => Promise.resolve(ConsolePageStub);
        });

        for (const mode of ['console-session', 'none'] as const) {
            it(`draws the contributed sign-in page for ${mode}, and no Stream Vessel sign-in`, async () => {
                branding.branding = ACME;
                TestBed.inject(ServerConfigStateService).set(dedicatedInstall(mode));
                await render();

                const page = query('app-console-page-stub').componentInstance as ConsolePageStub;
                expect(page.mode).toBe(mode);
                expect(page.branding).toEqual(ACME);
                expect(page.failed).toBe(false);
                expect(page.refusal).toBeNull();
                expectNoStreamVesselSignIn();
            });

            // The server has no Stream Vessel sign-in: a button here would lead nowhere.
            it(`says a build without that page has no provider sign-in for ${mode}, and offers no other`, async () => {
                consolePage = null;
                TestBed.inject(ServerConfigStateService).set(dedicatedInstall(mode));
                await render();

                expect(query('[data-testid="console-sign-in-missing"]').nativeElement.textContent)
                    .toContain('this build of Stream Vessel');
                expect(query('button')).toBeNull();
                expectNoStreamVesselSignIn();
            });
        }

        it('says so when the page does not load, and offers no Stream Vessel sign-in', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            consolePage = () => Promise.reject(new Error('chunk'));
            TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
            await render();

            expect(query('[data-testid="console-sign-in-load-failed"]')).toBeTruthy();
            expectNoStreamVesselSignIn();
        });

        // Drawing the page can send the user to the provider's console.
        it('does not draw a page that loads after the user left', async () => {
            let loaded: (page: Type<unknown>) => void;
            consolePage = () => new Promise(resolve => loaded = resolve);
            TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
            createComponent();
            fixture.detectChanges();
            const host = query('app-console-sign-in-host').componentInstance as ConsoleSignInHostComponent;

            fixture.destroy();
            loaded!(ConsolePageStub);
            await Promise.resolve();
            await Promise.resolve();

            expect(host.view).toBe('loading');
            expect(host.page).toBeNull();
        });

        it('passes a refused sign-in and its reason on, and drops both from the address', async () => {
            TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
            queryParams = { error: 'sign_in_failed', signInError: 'NotAConsoleUser' };
            await render();

            const page = query('app-console-page-stub').componentInstance as ConsolePageStub;
            expect(page.failed).toBe(true);
            expect(page.refusal).toBe('NotAConsoleUser');
            expect(router.navigate).toHaveBeenCalledWith([], expect.objectContaining({
                queryParams: { error: null, signInError: null }, replaceUrl: true,
            }));
        });

        it('shows the branding\'s logo, or its name where there is none, and reports a logo that does not load', async () => {
            branding.branding = ACME;
            TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
            await render();

            const logo = query('[data-testid="login-brand-logo"]').nativeElement as HTMLImageElement;
            expect(logo.getAttribute('alt')).toBe('Acme Cloud');
            expect(query('[data-testid="login-brand-name"]')).toBeNull();
            logo.dispatchEvent(new Event('error'));
            expect(branding.logoFailed).toHaveBeenCalledWith(ACME.logoUrl);

            branding.branding = { ...ACME, logoUrl: null };
            fixture.detectChanges();
            expect(query('[data-testid="login-brand-name"]').nativeElement.textContent).toBe('Acme Cloud');
        });

        it('keeps today\'s page on a shared install and on an older server', () => {
            for (const state of [configServing({}), { kind: 'older' as const }]) {
                TestBed.inject(ServerConfigStateService).set(state);
                createComponent();
                fixture.detectChanges();

                expect(query('app-console-sign-in-host')).toBeNull();
                expect(query('[data-testid="login-branding"]')).toBeNull();
                expect(query('[data-testid="login-google"]')).toBeTruthy();
                expect(query('app-email-login')).toBeTruthy();
                fixture.destroy();
            }
        });
    });

    describe('the server it signs in to', () => {

        let originalUrl: string;

        beforeEach(() => {
            originalUrl = environment.backEndUrl;
            environment.target = 'extension';
            environment.backEndUrl = 'https://app.example.com';
            useChosenServer('');
        });

        afterEach(() => {
            environment.backEndUrl = originalUrl;
            useChosenServer('');
        });

        const query = (selector: string) => fixture.debugElement.query(By.css(selector));

        it('shows the server in a packaged build, with every way to sign in on the default', () => {
            createComponent();
            fixture.detectChanges();

            expect(query('app-server-address')).toBeTruthy();
            expect(query('[data-testid="login-google"]')).toBeTruthy();
            expect(query('app-email-login')).toBeTruthy();
        });

        it('offers email only once the user picks another server', () => {
            createComponent();
            fixture.detectChanges();

            useChosenServer('https://sv.example.com');
            fixture.detectChanges();

            expect(query('[data-testid="login-google"]')).toBeNull();
            expect(query('[data-testid="login-github"]')).toBeNull();
            expect(query('app-email-login')).toBeTruthy();
        });

        it('offers email only in the community extension, even on the default server', () => {
            clientId = COMMUNITY_EXTENSION_ID;
            createComponent();
            fixture.detectChanges();

            expect(query('[data-testid="login-google"]')).toBeNull();
            expect(query('app-email-login')).toBeTruthy();
        });

        it('starts an email sign-in over when the server changes', () => {
            createComponent();
            fixture.detectChanges();
            const before = query('app-email-login');

            useChosenServer('https://sv.example.com');
            fixture.detectChanges();

            expect(query('app-email-login')).toBeTruthy();
            expect(query('app-email-login')).not.toBe(before);
        });

        it('locks the server while a provider sign-in runs', () => {
            loginService.login.mockReturnValue(NEVER);
            createComponent();
            fixture.detectChanges();

            query('[data-testid="login-google"]').nativeElement.click();
            fixture.detectChanges();

            expect(query('app-server-address').componentInstance.locked).toBe(true);
        });

        it('shows no server on web', () => {
            environment.target = 'web';
            createComponent();
            fixture.detectChanges();

            expect(query('app-server-address')).toBeNull();
        });
    });

    describe('provider button visibility', () => {

        function googleButton() {
            return fixture.debugElement.query(By.css('[data-testid="login-google"]'));
        }

        function githubButton() {
            return fixture.debugElement.query(By.css('[data-testid="login-github"]'));
        }

        it('offers the provider buttons on the web build', () => {
            environment.target = 'web';
            createComponent();
            fixture.detectChanges();

            expect(googleButton(), 'Google button should render on web').toBeTruthy();
            expect(githubButton(), 'GitHub button should render on web').toBeTruthy();
        });

        it('offers the provider buttons on the extension build', () => {
            environment.target = 'extension';
            createComponent();
            fixture.detectChanges();

            expect(googleButton(), 'Google button should render in the extension').toBeTruthy();
            expect(githubButton(), 'GitHub button should render in the extension').toBeTruthy();
            expect(fixture.debugElement.query(By.css('app-email-login')), 'the email path must still be offered').toBeTruthy();
        });

        it('offers the provider buttons on the desktop app, on the default server alone', () => {
            environment.target = 'desktop';
            createComponent();
            fixture.detectChanges();

            expect(googleButton(), 'Google button should render on desktop').toBeTruthy();
            expect(githubButton(), 'GitHub button should render on desktop').toBeTruthy();

            useChosenServer('https://sv.example.com');
            try {
                fixture.detectChanges();
                expect(googleButton(), 'another server').toBeFalsy();
                expect(githubButton(), 'another server').toBeFalsy();
                const emailCard = fixture.debugElement.query(By.css('app-email-login'));
                expect(emailCard, 'the email path must still be offered').toBeTruthy();
                expect(emailCard.componentInstance.showDivider, 'nothing above the divider').toBe(false);
            }
            finally {
                useChosenServer('');
            }
        });
    });

    describe('sign-in outcomes', () => {

        beforeEach(() => {
            environment.target = 'extension';
        });

        function errorText(): string {
            const line = fixture.debugElement.query(By.css('[data-testid="login-provider-error"]'));
            return line ? line.nativeElement.textContent.trim() : '';
        }

        it('goes through after-login once signed in', () => {
            loginService.login.mockReturnValue(of(undefined));
            createComponent();

            component.signIn('google');

            expect(router.navigate).toHaveBeenCalledTimes(1);

            expect(router.navigate).toHaveBeenCalledWith([AFTER_LOGIN_AND_REGISTRATION_PATH]);
            expect(router.navigateByUrl).not.toHaveBeenCalled();
        });

        it('asks for the host grant in words the user can act on', () => {
            loginService.login.mockReturnValue(throwError(() => new HostGrantDeniedError('app.streamvessel.com')));
            createComponent();

            component.signIn('google');
            fixture.detectChanges();

            expect(errorText()).toBe('Allow access to app.streamvessel.com to sign in.');
        });

        it('says something when the window closes with nothing to show for it', () => {
            // Silence here would make an unset APP_CHROMEEXTENSION_IDS invisible.
            loginService.login.mockReturnValue(throwError(() => new Error('The user did not approve access.')));
            createComponent();

            component.signIn('google');
            fixture.detectChanges();

            expect(errorText()).toBe('Sign in didn\'t complete. Please try again.');
        });

        it('names the rate limit rather than blaming the sign-in', () => {
            loginService.login.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 429 })));
            createComponent();

            component.signIn('google');
            fixture.detectChanges();

            expect(errorText()).toBe('Too many attempts. Please wait a minute.');
        });

        it('ignores a second click while a sign-in is still running', () => {
            // The packaged flow does not settle synchronously, so without the guard
            // an impatient user opens two auth windows and spends two codes.
            loginService.login.mockReturnValue(NEVER);
            createComponent();
            fixture.detectChanges();

            component.signIn('google');
            component.signIn('github');

            expect(loginService.login).toHaveBeenCalledTimes(1);

            fixture.detectChanges();
            expect(fixture.debugElement.query(By.css('[data-testid="login-google"]'))
                .nativeElement.disabled).toBe(true);
        });

        it('says to go on in the browser on desktop, and stops quietly when cancelled', () => {
            const running = new Subject<void>();
            loginService.login.mockReturnValue(running);
            loginService.cancel.mockImplementation(() => {
                Object.assign(loginService, { waitingForBrowser: false });
                running.error(new SignInCancelled());
            });
            createComponent();
            fixture.detectChanges();
            const notice = () => fixture.debugElement.query(By.css('[data-testid="login-in-browser"]'));
            expect(notice()).toBeNull();

            component.signIn('google');
            fixture.detectChanges();
            expect(notice(), 'the browser is not open yet').toBeNull();

            Object.assign(loginService, { waitingForBrowser: true });
            fixture.detectChanges();
            expect(notice()).toBeTruthy();

            fixture.debugElement.query(By.css('[data-testid="login-cancel"]')).nativeElement.click();
            fixture.detectChanges();
            expect(notice()).toBeNull();
            expect(errorText()).toBe('');
            expect(component.signingIn).toBe(false);
        });

        it('gives the browser sign-in up when the user leaves the page', () => {
            createComponent();
            expect(loginService.cancel).not.toHaveBeenCalled();
            fixture.destroy();
            expect(loginService.cancel).toHaveBeenCalledTimes(1);
        });

        it('clears a previous error when the user tries again', () => {
            loginService.login.mockReturnValue(throwError(() => new Error('nope')));
            createComponent();
            component.signIn('google');
            fixture.detectChanges();

            loginService.login.mockReturnValue(of(undefined));
            component.signIn('github');
            fixture.detectChanges();

            expect(errorText()).toBe('');
        });
    });
});
