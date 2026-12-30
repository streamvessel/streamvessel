import type { MockedObject } from 'vitest';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { environment } from '../../../environments/environment';
import { spyObj } from '../../../testing/spy-obj';
import { AnalyticsService } from '../../service/analytics.service';
import { AuthService } from '../../service/auth.service';
import { CONSOLE_SIGN_IN_ATTEMPT } from '../../service/console-sign-in';
import { ConsoleSignInAttempt, LEAVE_FOR_CONSOLE } from './console-sign-in';
import { LoginService } from '../../service/login.service';
import { HostPermissions } from '../../service/runtime/host-permissions';
import { KeyValueStorage } from '../../service/runtime/key-value-storage';
import { RuntimeInfo } from '../../service/runtime/runtime-info';
import { FakeKeyValueStorage } from '../../service/runtime/testing/fake-key-value-storage';
import { PRIMARY_PAINTER } from '../branding/ee-branding.service';
import { ServerConfigStateService } from '../../service/server-config/server-config-state.service';
import { dedicatedInstall } from '../../service/server-config/server-features.testing';
import { LoginComponent } from '../../sv/common/components/login/login.component';
import { HostGrantPrompter } from '../../sv/storage-manager/service/host-grant-prompter';
import { EeModule } from '../ee.module';

// The app's login page with this folder's real parts behind it.
describe('the login page of a storage provider\'s dedicated install', () => {

    let fixture: ComponentFixture<LoginComponent>;
    let router: MockedObject<Router>;
    let originalTarget: string;
    let queryParams: Record<string, string>;
    let leaveFor: ReturnType<typeof vi.fn>;

    const query = (selector: string) => fixture.debugElement.query(By.css(selector));

    beforeEach(() => {
        originalTarget = environment.target;
        environment.target = 'web';
        router = spyObj<Router>('Router', ['navigate', 'navigateByUrl']);
        const authService = spyObj<AuthService>('AuthService', ['saveRequestPath', 'peekLoginSource', 'peekSavedRequestPath']);
        authService.peekLoginSource.mockReturnValue('direct');
        authService.peekSavedRequestPath.mockReturnValue(null);
        queryParams = {};
        leaveFor = vi.fn();
        TestBed.configureTestingModule({
            imports: [LoginComponent, EeModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                { provide: LoginService, useValue: spyObj<LoginService>('LoginService', ['login', 'cancel']) },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackLogin']) },
                { provide: Router, useValue: router },
                { provide: AuthService, useValue: authService },
                { provide: ActivatedRoute, useFactory: () => ({ snapshot: { queryParamMap: convertToParamMap(queryParams) } }) },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: HostPermissions, useValue: spyObj<HostPermissions>('HostPermissions', ['contains', 'request']) },
                { provide: HostGrantPrompter, useValue: spyObj<HostGrantPrompter>('HostGrantPrompter', ['prompt']) },
                { provide: RuntimeInfo, useValue: { getClientId: () => undefined } },
                { provide: PRIMARY_PAINTER, useValue: () => undefined },
                // The console sign-in page leaves for the server's pickup; the test browser must stay.
                { provide: LEAVE_FOR_CONSOLE, useValue: leaveFor },
                { provide: CONSOLE_SIGN_IN_ATTEMPT, useValue: new ConsoleSignInAttempt(null) },
            ]
        });
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    /** The login page alone. The test browser cannot reach the logo, so a spec reads it before waiting. */
    function create(): void {
        fixture = TestBed.createComponent(LoginComponent);
        fixture.detectChanges();
    }

    /** Waits for the sign-in page's code, which is loaded on demand. */
    async function render(): Promise<void> {
        create();
        await pageLoaded();
    }

    async function pageLoaded(): Promise<void> {
        await vi.waitFor(() => {
            fixture.detectChanges();
            expect(query('app-console-sign-in')).toBeTruthy();
        });
    }

    it('shows the provider\'s console sign-in page and branding, and no Stream Vessel sign-in', async () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
        create();

        const logo = query('[data-testid="login-brand-logo"]').nativeElement as HTMLImageElement;
        expect(logo.getAttribute('src')).toBe('https://acme.example/logo.svg');
        expect(logo.getAttribute('alt')).toBe('Acme Cloud');
        // The logo usually carries the name, so the name is not repeated beside it.
        expect(query('[data-testid="login-brand-name"]')).toBeNull();
        await pageLoaded();
        expect(query('app-console-sign-in').componentInstance.mode).toBe('console-session');
        expect(query('[data-testid="login-google"]')).toBeNull();
        expect(query('[data-testid="login-github"]')).toBeNull();
        expect(query('app-email-login')).toBeNull();
        // The page itself never navigates, so the sign-in guards cannot send anyone round again.
        expect(router.navigate).not.toHaveBeenCalled();
        expect(router.navigateByUrl).not.toHaveBeenCalled();
    });

    it('shows the provider\'s name where it gave no logo', async () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session', { name: 'Acme Cloud' }));
        await render();

        expect(query('[data-testid="login-brand-name"]').nativeElement.textContent).toBe('Acme Cloud');
        expect(query('[data-testid="login-brand-logo"]')).toBeNull();
    });

    it('shows the name in place of a logo the browser could not load', () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
        create();

        query('[data-testid="login-brand-logo"]').nativeElement.dispatchEvent(new Event('error'));
        fixture.detectChanges();

        expect(query('[data-testid="login-brand-logo"]')).toBeNull();
        expect(query('[data-testid="login-brand-name"]').nativeElement.textContent).toBe('Acme Cloud');
    });

    it('passes a failed sign-in on to the console page rather than starting another', async () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
        queryParams = { error: 'sign_in_failed' };
        await render();

        expect(query('app-console-sign-in').componentInstance.failed).toBe(true);
        expect(leaveFor).not.toHaveBeenCalled();
    });

    it('passes the reason the server refused a console sign-in on, and drops it from the address', async () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session'));
        queryParams = { error: 'sign_in_failed', signInError: 'NotAConsoleUser' };
        await render();

        expect(query('app-console-sign-in').componentInstance.refusal).toBe('NotAConsoleUser');
        expect(router.navigate).toHaveBeenCalledWith([], expect.objectContaining({
            queryParams: { error: null, signInError: null }, replaceUrl: true,
        }));
    });

    it('shows the no-sign-in page where the install has none', async () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall('none'));
        await render();

        expect(query('app-console-sign-in').componentInstance.mode).toBe('none');
        expect(query('app-email-login')).toBeNull();
    });
});
