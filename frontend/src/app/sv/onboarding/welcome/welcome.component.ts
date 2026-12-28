import { Component, NgZone, OnDestroy, OnInit, forwardRef, inject, ChangeDetectionStrategy } from '@angular/core';
import { ServerFeatures } from '../../../service/server-config/server-features.service';
import { DOCUMENT } from '@angular/common';
import { Router } from '@angular/router';
import { MenuItem } from 'primeng/api';
import { PROVIDER_TEMPLATES, ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { AnalyticsService, WelcomeCta } from '../../../service/analytics.service';
import { OnboardingStateService } from '../../../service/onboarding-state.service';
import { AuthService } from '../../../service/auth.service';
import { FeaturesService } from '../../../service/features.service';
import { loginAvailable } from '../../../service/login-availability';
import { WELCOME_FLOW, WelcomeStepper } from '../../../service/welcome-flow';
import { WelcomeVisit } from './welcome-visit';
import { addable, appPlaces } from '../../storage-manager/connectors/connection-types';
import { WEBDAV_PROVIDER_TEMPLATES, WebDavProviderId } from '../../storage-manager/connectors/webdav/webdav-providers';

/**
 * On screen this long without a press and the page counts as seen. Before then, or until
 * something is pressed, opening the app with no connection shows it again (`firstRunGuard`):
 * an install opens it on its own, often before anyone is ready to set anything up.
 */
export const SEEN_AFTER_MS = 10_000;

@Component({
    selector: 'app-welcome',
    templateUrl: './welcome.component.html',
    styleUrls: ['./welcome.component.scss'],
    standalone: false,
    changeDetection: ChangeDetectionStrategy.Eager,
    providers: [{ provide: WelcomeStepper, useExisting: forwardRef(() => WelcomeComponent) }]
})
export class WelcomeComponent implements OnInit, OnDestroy, WelcomeStepper {

    readonly flow = inject(WELCOME_FLOW);

    readonly loginAvailable = loginAvailable(this.features);

    /** Whether this app can save a WebDAV connection, as the connections page decides. */
    readonly webdavAvailable = addable('webdav', inject(ServerFeatures), appPlaces(this.features));

    readonly s3Providers = PROVIDER_TEMPLATES;
    /** The dialog's server types; its "Other WebDAV server" is "Other…" here, as S3's is. */
    readonly webdavServers = WEBDAV_PROVIDER_TEMPLATES
        .map(t => ({ id: t.id, label: t.id === 'generic' ? 'Other…' : t.label }));

    /** Which kind's tiles are on screen. S3 to start with: most people come with S3. */
    kind: 's3' | 'webdav' = 's3';

    /**
     * Which provider the keys are for, asked before opening a guide: the providers the flow has
     * a guide for, and "Other…", which opens `setupGuideUrl`.
     */
    readonly guideItems: MenuItem[] = [{
        label: this.flow.setupGuidePrompt,
        items: PROVIDER_TEMPLATES.filter(t => t.id === 'other' || this.flow.setupGuides[t.id]).map(t => ({
            label: t.label,
            automationId: `welcome-guide-${t.id}`,
            command: () => this.openGuide(t.id)
        }))
    }];

    /** Index into `flow.steps`; equal to its length once the final page is on screen. */
    step = 0;

    /** Anything on the page was pressed, a flow's step included. */
    private acted = false;
    private seen = false;
    private visit?: WelcomeVisit;
    private readonly document = inject(DOCUMENT);
    private readonly zone = inject(NgZone);

    constructor(
        private analytics: AnalyticsService,
        private onboardingState: OnboardingStateService,
        private router: Router,
        private auth: AuthService,
        private features: FeaturesService
    ) {}

    ngOnInit(): void {
        this.analytics.trackWelcomeShown();
        // Outside the zone: a tab switch changes nothing on screen.
        this.visit = this.zone.runOutsideAngular(() => {
            const visit = new WelcomeVisit(this.document, (reason, visibleMs, openedVisible) =>
                this.analytics.trackWelcomeLeft({ reason, visibleMs, openedVisible, acted: this.acted }));
            visit.whenSeenFor(SEEN_AFTER_MS, () => this.markSeen());
            return visit;
        });
    }

    ngOnDestroy(): void {
        this.visit?.end();
    }

    next(): void {
        this.interacted();
        this.step++;
    }

    onProvider(provider: ProviderId): void {
        this.act('provider', provider);
        void this.router.navigate(['/s3-connections'], { queryParams: { openDialog: 'true', provider } });
    }

    chooseKind(kind: 's3' | 'webdav'): void {
        this.interacted();
        this.kind = kind;
    }

    onWebDavServer(server: WebDavProviderId): void {
        this.act('webdav', server);
        void this.router.navigate(['/s3-connections'],
            { queryParams: { openDialog: 'true', connector: 'webdav', provider: server } });
    }

    /** Asks which provider the keys are for, on `guideMenu`; without guides there is nothing to ask. */
    onSetupGuide(guideMenu: { toggle(event: Event): void }, event: Event): void {
        this.act('secondary');
        if (Object.keys(this.flow.setupGuides).length === 0) {
            this.analytics.trackWelcomeGuideOpened();
            this.openTab(this.flow.setupGuideUrl);
            return;
        }
        guideMenu.toggle(event);
    }

    onWebDavGuide(): void {
        this.act('secondary');
        this.analytics.trackWelcomeGuideOpened('webdav');
        this.openTab(this.flow.webdavGuideUrl);
    }

    onSignIn(): void {
        this.act('sign-in');
        this.auth.login(undefined, 'welcome');
    }

    onSkip(): void {
        this.act('skip');
        void this.router.navigate(['/s3-connections']);
    }

    private openGuide(provider: ProviderId): void {
        this.analytics.trackWelcomeGuideOpened(provider);
        this.openTab(this.flow.setupGuides[provider] ?? this.flow.setupGuideUrl);
    }

    private act(cta: WelcomeCta, provider?: ProviderId | WebDavProviderId): void {
        this.interacted();
        this.analytics.trackWelcomeCtaClicked(cta, provider);
    }

    private interacted(): void {
        this.acted = true;
        this.markSeen();
    }

    private markSeen(): void {
        if (this.seen) {
            return;
        }
        this.seen = true;
        this.onboardingState.markWelcomeSeen()
            .catch(err => console.warn('[onboarding] markWelcomeSeen failed', err));
    }

    private openTab(url: string): void {
        window.open(url, '_blank', 'noopener,noreferrer');
    }
}
