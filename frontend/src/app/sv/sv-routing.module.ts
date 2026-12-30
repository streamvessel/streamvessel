import { inject, NgModule } from '@angular/core';
import { RouterModule, Routes, ROUTES } from '@angular/router';
import { SIGNED_IN_PAGES, SignedInPage } from '../extension-points/signed-in-pages';
import { MyProfileComponent } from "./common/components/my-profile/my-profile.component";
import { ExplorerShellComponent } from "./storage-manager/component/explorer-shell/explorer-shell.component";
import { S3ConnectionsComponent } from "./storage-manager/component/s3-connections/s3-connections.component";
import { isRegistrationCompletedGuard } from "./common/service/is-registration-completed.guard";
import { openConnectionRedirectGuard } from "./storage-manager/component/explorer-shell/open-connection-redirect.guard";
import { WelcomeComponent } from './onboarding/welcome/welcome.component';
import { firstRunGuard, welcomeGuard } from './onboarding/welcome/welcome.guard';
import { MaintenanceComponent } from './storage-manager/component/maintenance/maintenance.component';
import { automationsEnabledGuard, logAgentsEnabledGuard, mcpEnabledGuard, profilePageGuard, publicLinksEnabledGuard, sharingEnabledGuard } from './storage-manager/common/sharing-enabled.guard';
import { PublicLinkPageComponent } from './storage-manager/public-link/page/public-link-page.component';
import { PublicLinksComponent } from './storage-manager/public-link/links/public-links.component';
import { maintenanceEnabledGuard } from './storage-manager/common/maintenance-enabled.guard';
import { registeredIfSignedInGuard } from './common/service/registered-if-signed-in.guard';
import { localOnlyClient, packagedApp } from '../service/target';
import { registeredKeepingUrlGuard } from './common/service/registered-keeping-url.guard';
import { uncopiedKeyGuard } from './storage-manager/share/uncopied-key.service';
import { ThisPcHomeComponent } from './storage-manager/component/this-pc-home/this-pc-home.component';
import { thisPcHomeGuard } from './storage-manager/component/this-pc-home/this-pc-home.guard';

const REGISTRATION_CHECK = localOnlyClient() ? [] : [isRegistrationCompletedGuard];

// The pages that open the Share dialog ask before leaving while a key in it is uncopied.
const KEEPS_UNCOPIED_KEY = [uncopiedKeyGuard];

// Exported so a spec can route against the real table rather than a copy of it.
export const SV_ROUTES: Routes = [
    { path: '', component: S3ConnectionsComponent, canActivate: [...REGISTRATION_CHECK, firstRunGuard],
      canDeactivate: KEEPS_UNCOPIED_KEY },
    { path: 'my-profile', component: MyProfileComponent, canMatch: [profilePageGuard] },
    { path: 's3-explorer', component: ExplorerShellComponent, canActivate: REGISTRATION_CHECK, canDeactivate: KEEPS_UNCOPIED_KEY },
    // Never activates: the guard always redirects onto the entry above, which is
    // where isRegistrationCompletedGuard then runs.
    { path: 's3-explorer/:connectionId', component: ExplorerShellComponent, canActivate: [openConnectionRedirectGuard] },
    // This PC's starting view: its folders and drives, as File Explorer opens This PC.
    { path: 'this-pc', component: ThisPcHomeComponent, canActivate: [...REGISTRATION_CHECK, thisPcHomeGuard] },
    { path: 'welcome', component: WelcomeComponent, canActivate: [welcomeGuard] },
    { path: 's3-connections', component: S3ConnectionsComponent, canActivate: REGISTRATION_CHECK,
      canDeactivate: KEEPS_UNCOPIED_KEY },
    // A visitor's page for a public link: no guard, signed in or not (the parent route lets it
    // through too, see app-routing.module.ts). No feature flag either: a link already handed out
    // keeps working whatever a build says.
    { path: 'p/:token', component: PublicLinkPageComponent },
    { path: 'public-links', component: PublicLinksComponent, canActivate: REGISTRATION_CHECK, canMatch: [publicLinksEnabledGuard] },
    {
        path: 'automations',
        loadComponent: () => import('./automations/page/automations-page.component')
            .then(m => m.AutomationsPageComponent),
        canActivate: REGISTRATION_CHECK, canMatch: [automationsEnabledGuard]
    },
    {
        path: 'automations/:id',
        loadComponent: () => import('./automations/detail/automation-detail.component')
            .then(m => m.AutomationDetailComponent),
        canActivate: REGISTRATION_CHECK, canMatch: [automationsEnabledGuard]
    },
    { path: 'maintenance', component: MaintenanceComponent, canActivate: REGISTRATION_CHECK, canMatch: [maintenanceEnabledGuard] },
    // MCP OAuth sign-in: the authorization server sends both the signed-out hand-off and the
    // consent screen here, on the web host only, so a packaged build has no such route. Signed in
    // by the parent route's guard; the saved-path return brings the user back with the query intact.
    ...(packagedApp() ? [] : [{
        path: 'mcp/connect',
        loadComponent: () => import('./common/components/mcp/mcp-consent.component')
            .then(m => m.McpConsentComponent),
        canMatch: [mcpEnabledGuard],
        canActivate: [registeredKeepingUrlGuard]
    }]),
    {
        path: 'mcp',
        loadComponent: () => import('./common/components/mcp/mcp-access.component')
            .then(m => m.McpAccessComponent),
        canMatch: [mcpEnabledGuard],
        canActivate: [registeredIfSignedInGuard]
    },
    {
        // The account's activity log (the server's /api/mcp/audit-log).
        path: 'activity-log',
        loadComponent: () => import('./common/components/mcp/audit-log/audit-log-page.component')
            .then(m => m.AuditLogPageComponent),
        canMatch: [mcpEnabledGuard],
        canActivate: [registeredIfSignedInGuard]
    },
    {
        path: 'log-agents',
        loadComponent: () => import('./common/components/log-agents/log-agents-page.component')
            .then(m => m.LogAgentsPageComponent),
        canMatch: [logAgentsEnabledGuard],
        canActivate: [registeredIfSignedInGuard]
    },
    {
        path: 'sharing',
        loadComponent: () => import('./storage-manager/component/sharing/sharing.component')
            .then(m => m.SharingComponent),
        canMatch: [sharingEnabledGuard],
        // Signed out, the page is the invitation to sign in, as the MCP page is.
        canActivate: [registeredIfSignedInGuard]
    }
];

/** The routes of the contributed pages (`SIGNED_IN_PAGES`), under the guard that keeps a link's query. */
export function signedInPageRoutes(pages: readonly SignedInPage[] | null): Routes {
    return packagedApp() ? [] : (pages ?? []).map(({ path, loadComponent }) =>
        ({ path, loadComponent, canActivate: [registeredKeepingUrlGuard] }));
}

@NgModule({
    imports: [RouterModule.forChild(SV_ROUTES)],
    // The router reads every ROUTES of the lazy module, so these stand beside the table above.
    providers: [{
        provide: ROUTES,
        useFactory: () => signedInPageRoutes(inject(SIGNED_IN_PAGES, { optional: true })),
        multi: true,
    }],
    exports: [RouterModule]
})
export class SvRoutingModule {
}
