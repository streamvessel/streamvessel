import { TestBed } from '@angular/core/testing';
import { CONSOLE_SIGN_IN_PAGE } from '../extension-points/console-sign-in-page';
import { COMPANY_RECORDINGS } from '../extension-points/company-recordings';
import { SIGNED_IN_PAGES } from '../extension-points/signed-in-pages';
import { AuthService } from '../service/auth.service';
import { CONSOLE_SIGN_IN_ATTEMPT } from '../service/console-sign-in';
import { ConsoleWatcher } from '../service/console-watcher';
import { FederatedSignIn } from '../service/federated-sign-in';
import { BrandingService } from '../service/server-config/branding.service';
import { EeBrandingService } from './branding/ee-branding.service';
import { ConsoleSignInAttempt } from './console-sign-in/console-sign-in';
import { EeConsoleWatcher } from './console-sign-in/ee-console-watcher';
import { EeFederatedSignIn } from './console-sign-in/ee-federated-sign-in';
import { EeModule } from './ee.module';

describe('EeModule', () => {
    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [EeModule],
            providers: [{ provide: AuthService, useValue: {} }],
        });
    });

    it('puts its own services in place of the shell\'s defaults', () => {
        expect(TestBed.inject(BrandingService)).toBeInstanceOf(EeBrandingService);
        expect(TestBed.inject(ConsoleWatcher)).toBeInstanceOf(EeConsoleWatcher);
        expect(TestBed.inject(FederatedSignIn)).toBeInstanceOf(EeFederatedSignIn);
        expect(TestBed.inject(CONSOLE_SIGN_IN_ATTEMPT)).toBeInstanceOf(ConsoleSignInAttempt);
    });

    it('contributes the console sign-in page', async () => {
        const { ConsoleSignInComponent } = await import('./console-sign-in/console-sign-in.component');

        expect(await TestBed.inject(CONSOLE_SIGN_IN_PAGE)()).toBe(ConsoleSignInComponent);
    });

    it('contributes the company-wide recordings and their choice of users', async () => {
        const { ArchiveScopeComponent } = await import('./company-recordings/archive-scope.component');

        expect(await TestBed.inject(COMPANY_RECORDINGS).loadArchiveScope()).toBe(ArchiveScopeComponent);
    });

    it('contributes the page a provider\'s console opens a bucket at', async () => {
        const { OpenLinkComponent } = await import('./open-link/open-link.component');

        const [page, ...others] = TestBed.inject(SIGNED_IN_PAGES);

        expect(others).toEqual([]);
        expect(page.path).toBe('open');
        expect(await page.loadComponent()).toBe(OpenLinkComponent);
    });
});
