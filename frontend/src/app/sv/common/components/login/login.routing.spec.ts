import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Location } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of } from 'rxjs';
import { routes } from '../../../../app-routing.module';
import { AuthService } from '../../../../service/auth.service';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { LoginService } from '../../../../service/login.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { FeaturesService } from '../../../../service/features.service';

/**
 * Verifies that a logged-out user can reach /login using the real app routes.
 *
 * Regression test: login must be a sibling of the isLoggedInGuard-protected
 * SvModule route, not a child of it. If login is nested under the guarded
 * parent, isLoggedInGuard rejects → authService.login() → navigates to
 * /login → infinite loop.
 */
describe('Login route accessibility', () => {

    it('should allow a logged-out user to reach /login', async () => {
        const authService = {
            isUserLoggedIn: () => of(false),
            login: vi.fn(),
            peekLoginSource: () => 'direct' as const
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
                { provide: AnalyticsService, useValue: { trackLogin: () => { } } },
                { provide: FeaturesService, useValue: { isEnabled: () => false } }
            ]
        });

        const router = TestBed.inject(Router);
        const location = TestBed.inject(Location);

        await router.navigateByUrl('/login');

        expect(location.path()).toBe('/login');
        expect(authService.login).not.toHaveBeenCalled();
    });
});
