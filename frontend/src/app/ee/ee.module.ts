import { NgModule } from '@angular/core';
import { CONSOLE_SIGN_IN_PAGE } from '../extension-points/console-sign-in-page';
import { COMPANY_RECORDINGS } from '../extension-points/company-recordings';
import { SIGNED_IN_PAGES } from '../extension-points/signed-in-pages';
import { CONSOLE_SIGN_IN_ATTEMPT } from '../service/console-sign-in';
import { ConsoleWatcher } from '../service/console-watcher';
import { FederatedSignIn } from '../service/federated-sign-in';
import { BrandingService } from '../service/server-config/branding.service';
import { EeBrandingService } from './branding/ee-branding.service';
import { COMPANY_RECORDINGS_FEATURE } from './company-recordings/company-recordings';
import { ConsoleSignInAttempt, tabStorage } from './console-sign-in/console-sign-in';
import { EeConsoleWatcher } from './console-sign-in/ee-console-watcher';
import { EeFederatedSignIn } from './console-sign-in/ee-federated-sign-in';

/**
 * The web app's half of the Enterprise features, plugged into the shell through the seams in
 * `extension-points/` and the root services it rebinds: a storage provider's dedicated install, and
 * company-wide Zoom and Webex. Each acts only where the server reports it.
 *
 * It is in the initial bundle, so it reaches `sv/` only through a dynamic `import()`:
 * `scripts/eager-imports.test.mjs` fails on a static one, however indirect.
 */
@NgModule({
    providers: [
        { provide: BrandingService, useClass: EeBrandingService },
        { provide: ConsoleWatcher, useClass: EeConsoleWatcher },
        { provide: FederatedSignIn, useClass: EeFederatedSignIn },
        { provide: CONSOLE_SIGN_IN_ATTEMPT, useFactory: () => new ConsoleSignInAttempt(tabStorage()) },
        {
            provide: CONSOLE_SIGN_IN_PAGE,
            useValue: () => import('./console-sign-in/console-sign-in.component')
                .then(m => m.ConsoleSignInComponent),
        },
        { provide: COMPANY_RECORDINGS, useValue: COMPANY_RECORDINGS_FEATURE },
        {
            // A provider's console opens a bucket here: `?bucket=&prefix=`.
            provide: SIGNED_IN_PAGES,
            useValue: {
                path: 'open',
                loadComponent: () => import('./open-link/open-link.component')
                    .then(m => m.OpenLinkComponent),
            },
            multi: true,
        },
    ],
})
export class EeModule {}
