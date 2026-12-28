import { TestBed } from '@angular/core/testing';
import { provideRouter, UrlTree } from '@angular/router';
import { FeaturesService } from './features.service';
import { loginEnabledGuard } from './login-enabled.guard';

describe('loginEnabledGuard', () => {
    let loginDisabled: boolean;

    const run = () => TestBed.runInInjectionContext(() => loginEnabledGuard({} as any, {} as any));

    beforeEach(() => {
        loginDisabled = false;
        TestBed.configureTestingModule({
            providers: [
                provideRouter([]),
                { provide: FeaturesService,
                    useValue: { isEnabled: (flag: string) => flag === 'DISABLE_LOGIN' && loginDisabled } },
            ],
        });
    });

    it('allows the login routes when login is available', () => {
        expect(run()).toBe(true);
    });

    it('redirects home when login is disabled', () => {
        loginDisabled = true;

        expect((run() as UrlTree).toString()).toBe('/');
    });
});
