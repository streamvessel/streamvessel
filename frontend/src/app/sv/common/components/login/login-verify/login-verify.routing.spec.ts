import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Location } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of } from 'rxjs';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
// Five levels, not four. This file sits one directory deeper than
// login.routing.spec.ts, which it is otherwise modelled on — copying that file's
// import block verbatim resolves to src/app/sv/app-routing.module and fails to
// compile, taking the whole Karma run down with it.
import { routes } from '../../../../../app-routing.module';
import { AuthService } from '../../../../../service/auth.service';
import { LayoutService } from '../../../../../layout/service/app.layout.service';
import { LoginService } from '../../../../../service/login.service';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { FeaturesService } from '../../../../../service/features.service';

/**
 * Verifies that the emailed magic link lands on a real route.
 *
 * Regression test for two things at once: that `login/verify` is a sibling of the
 * isLoggedInGuard-protected SvModule route rather than a child of it (the mistake
 * login.routing.spec.ts was written for), and that declaring it next to `login` does
 * not get shadowed by it.
 */
describe('Login verify route accessibility', () => {

    let router: Router;
    let location: Location;
    let authService: {
        isUserLoggedIn: () => unknown;
        login: Mock;
        peekLoginSource: () => string;
    };

    beforeEach(() => {
        authService = {
            isUserLoggedIn: () => of(false),
            login: vi.fn(),
            peekLoginSource: () => 'direct'
        };

        TestBed.configureTestingModule({
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                provideRouter(routes),
                { provide: AuthService, useValue: authService },
                { provide: LayoutService, useValue: {} },
                { provide: LoginService, useValue: {} },
                { provide: AnalyticsService, useValue: { trackLogin: () => undefined } },
                { provide: FeaturesService, useValue: { isEnabled: () => false } }
            ]
        });

        router = TestBed.inject(Router);
        location = TestBed.inject(Location);
    });

    it('should allow a logged-out user to reach /login/verify', async () => {
        await router.navigateByUrl('/login/verify#token=abc123');

        expect(location.path()).toBe('/login/verify');
        expect(authService.login).not.toHaveBeenCalled();
    });

    it('should still route /login itself', async () => {
        await router.navigateByUrl('/login');

        expect(location.path()).toBe('/login');
    });
});
