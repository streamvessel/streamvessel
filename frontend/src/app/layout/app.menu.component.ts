import { Component, DestroyRef, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { combineLatest, filter, startWith, withLatestFrom } from 'rxjs';
import { LayoutService } from './service/app.layout.service';
import { MENU_ITEMS, MenuSection } from '../extension-points/extension-points';
import { AnalyticsService } from '../service/analytics.service';
import { FeaturesService } from '../service/features.service';
import { packagedApp } from '../service/target';
import { maintenanceVisibility } from '../service/maintenance-enabled';
import { ServerFeatures, Visibility } from '../service/server-config/server-features.service';
import { loginAvailable } from '../service/login-availability';
import { AuthService } from '../service/auth.service';
import { privacyUrl } from '../service/legal-links';

interface MenuEntry {
    label: string;
    routerLink?: string[];
    comingSoon?: boolean;
    testId?: string;
}

@Component({
    selector: 'app-menu',
    templateUrl: './app.menu.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AppMenuComponent implements OnInit {

    model: any[] = [];

    private readonly destroyRef = inject(DestroyRef);
    private readonly contributions = inject(MENU_ITEMS, { optional: true }) ?? [];

    constructor(
        public layoutService: LayoutService,
        private analytics: AnalyticsService,
        private features: FeaturesService,
        private auth: AuthService,
        private server: ServerFeatures,
    ) {
    }

    ngOnInit() {
        // The seed builds the initial menu (on web the real answer only arrives after a
        // backend round trip, and the rest of the menu has nothing to do with it).
        // Rebuilt when the server's answer arrives or changes (sign-in, another server).
        combineLatest([this.auth.signedIn$.pipe(startWith(false)), this.server.changes$])
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(([signedIn]) => this.model = this.buildModel(signedIn));
        // The menu is an overlay, off screen until opened: its 'Sign in' row counts as shown
        // when the menu opens, never when it is built. withLatestFrom waits for the real
        // answer, so the seed's signed-out row is never counted.
        this.layoutService.menuOpened$
            .pipe(
                withLatestFrom(this.auth.signedIn$),
                filter(([, signedIn]) => !signedIn && this.accountSectionVisible(false)),
                takeUntilDestroyed(this.destroyRef),
            )
            .subscribe(() => this.analytics.trackSignInPromptShown('menu'));
    }

    private buildModel(signedIn: boolean): any[] {
        const model: any[] = [];
        const accountVisible = this.accountSectionVisible(signedIn);
        const s3Items: MenuEntry[] = [
            { label: 'Connections', routerLink: ['s3-connections'] },
            { label: 'Explorer', routerLink: ['s3-explorer'] },
        ];
        // Right after Explorer: what people come for is using their storage from an AI app;
        // last under Account, it read as a setting. Shown where the Account section is,
        // because the page needs an account (signed out, it is the invitation to make one).
        this.add(s3Items, 'AI apps', 'mcp', accountVisible ? this.server.state('mcp') : 'hidden');
        // Signed in only: the log belongs to the account.
        this.add(s3Items, 'Activity log', 'activity-log', signedIn ? this.server.state('mcp') : 'hidden');
        // Signed in only: agents belong to the account, and the page has no signed-out invitation.
        this.add(s3Items, 'Log agents', 'log-agents', signedIn ? this.server.state('logIngest') : 'hidden');
        this.add(s3Items, 'Maintenance', 'maintenance', maintenanceVisibility(this.server));
        // Signed out too: the page it links to asks for an account, which is the way in.
        this.add(s3Items, 'Shared access', 'sharing', this.server.state('sharing'));
        // Signed in only: these pages list the account's own and have no signed-out invitation.
        this.add(s3Items, 'Public links', 'public-links', signedIn ? this.server.state('publicLinks') : 'hidden');
        this.add(s3Items, 'Automations', 'automations', signedIn ? this.server.state('automations') : 'hidden');
        // Storage, not S3: it holds This PC, WebDAV and the rest as well.
        model.push({ label: 'Storage', items: s3Items });
        const accountItems = !accountVisible ? []
            : !signedIn ? [{ label: 'Sign in or sign up', routerLink: ['/login'], command: () => this.onSignInClicked() }]
            : this.server.profilePage() ? [{ label: 'My profile', routerLink: ['my-profile'] }]
            : [];
        if (accountItems.length) {
            model.push({ label: 'Account', items: accountItems });
        }
        if (packagedApp()) {
            model.push(this.buildHelpSection());
        }
        return model;
    }

    private add(items: MenuEntry[], label: string, path: string, visibility: Visibility): void {
        if (visibility === 'shown') {
            items.push({ label, routerLink: [path] });
        } else if (visibility === 'coming-soon') {
            items.push({ label, comingSoon: true, testId: `menu-coming-soon-${path}` });
        }
    }

    /** Whether `buildModel` renders the Account section at all for this state. */
    private accountSectionVisible(signedIn: boolean): boolean {
        return loginAvailable(this.features) && (signedIn || packagedApp());
    }

    /** routerLink already navigates; this only records the click for analytics. */
    private onSignInClicked(): void {
        this.analytics.trackSignInPromptClicked('menu');
        this.auth.saveLoginSource('menu');
    }


    private buildHelpSection() {
        const privacy = privacyUrl();
        return {
            label: 'Help & feedback',
            items: [
                ...this.contributedItems('help'),
                {
                    label: 'Privacy policy',
                    icon: 'pi pi-shield',
                    url: privacy ?? undefined,
                    visible: privacy !== null,
                    target: '_blank'
                }
            ]
        };
    }

    private contributedItems(section: MenuSection): any[] {
        return this.contributions
            .filter(contribution => contribution.section === section)
            .flatMap(contribution => contribution.items());
    }
}
