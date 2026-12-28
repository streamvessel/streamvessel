import { RouterModule } from '@angular/router';
import { NgModule } from '@angular/core';
import { NotfoundComponent } from './notfound/notfound.component';
import { AppLayoutComponent } from "./layout/app.layout.component";
import {
    RedirectAfterLoginComponent
} from "./sv/common/components/redirect-after-login/redirect-after-login.component";
import {
    isLoggedInGuard, signedInOrPublicLinkChildGuard, signedInOrPublicLinkGuard
} from "./service/is-logged-in.guard";
import { isLoggedOutGuard } from "./service/is-logged-out.guard";
import { afterLoginGuard } from "./service/after-login.guard";
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from "./route-constants";
import { externalRedirectGuard } from "./service/external-redirect.guard";
import { loginEnabledGuard } from "./service/login-enabled.guard";
import { localOnlyClient } from './service/target';
import { privacyUrl, termsUrl } from './service/legal-links';

const AFTER_LOGIN = {
    path: AFTER_LOGIN_AND_REGISTRATION_PATH, component: RedirectAfterLoginComponent, canActivate: [
        isLoggedInGuard, afterLoginGuard
    ],
}

const OTHER = [
    { path: 'notfound', component: NotfoundComponent },
    { path: '**', redirectTo: '/notfound' }
]

const APP = [{
    path: '', component: AppLayoutComponent,
        children: [
        {
            path: '',
            loadChildren: () => import('./sv/sv.module').then(m => m.SvModule),
            // A public link's page is the one route under here a visitor reaches signed out.
            canActivate: localOnlyClient() ? [] : [signedInOrPublicLinkGuard],
            canActivateChild: localOnlyClient() ? [] : [signedInOrPublicLinkChildGuard]
        },
        {
            // Landing route for the emailed magic link. Declared before `login` purely
            // for clarity — Angular does backtrack out of a partial prefix match, so
            // either order matches correctly.
            //
            // isLoggedOutGuard is doing real work here: an already-signed-in user who
            // clicks the link is sent to after-login WITHOUT burning the token.
            path: 'login/verify',
            loadComponent: () => import('./sv/common/components/login/login-verify/login-verify.component')
                .then(m => m.LoginVerifyComponent),
            canActivate: [loginEnabledGuard, isLoggedOutGuard]
        },
        {
            path: 'login',
            loadComponent: () => import('./sv/common/components/login/login.component').then(m => m.LoginComponent),
            canActivate: [loginEnabledGuard, isLoggedOutGuard]
        }
    ]
}]


const SITE_PAGES: ReadonlyArray<[path: string, url: string | null]> = [
    ['tos', termsUrl()],
    ['privacy', privacyUrl()],
    ['faq', 'https://streamvessel.com/faq'],
    ['contact-us', 'https://streamvessel.com/contact-us'],
];

const SITE_REDIRECTS = SITE_PAGES.filter(([, url]) => url).map(([page, url]) => ({
    path: page,
    // Guard always redirects to the Astro site and returns false, so the
    // placeholder component never renders (Angular requires one of
    // component/children/redirectTo, and redirectTo can't combine with canActivate).
    canActivate: [externalRedirectGuard(url!)],
    component: NotfoundComponent
}));

export const routes = [AFTER_LOGIN, ...SITE_REDIRECTS, ...APP, ...OTHER]


@NgModule({
    imports: [
        RouterModule.forRoot(
            routes,
            {
                scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled', onSameUrlNavigation: 'reload',
                // A Back a guard refuses (an uncopied key in the Share dialog) returns to the entry it
                // left, rather than writing the current address over the previous one.
                canceledNavigationResolution: 'computed',
                // enableTracing: true,
            }
        )
    ],
    exports: [RouterModule]
})
export class AppRoutingModule {
}
