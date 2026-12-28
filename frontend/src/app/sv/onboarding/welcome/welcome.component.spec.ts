import type { Mock, MockedObject } from 'vitest';
import { environment } from '../../../../environments/environment';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, NO_ERRORS_SCHEMA, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { SEEN_AFTER_MS, WelcomeComponent } from './welcome.component';
import { ProviderTilesComponent } from '../../storage-manager/component/provider-tiles/provider-tiles.component';
import { AnalyticsService } from '../../../service/analytics.service';
import { spyObj } from '../../../../testing/spy-obj';
import { OnboardingStateService } from '../../../service/onboarding-state.service';
import { AuthService } from '../../../service/auth.service';
import { FeaturesService } from '../../../service/features.service';
import { PROVIDER_TEMPLATES } from '@stream-vessel/s3-endpoint-kit';
import { DEFAULT_WELCOME_FLOW, WELCOME_FLOW, WelcomeFlow, WelcomeStepper } from '../../../service/welcome-flow';

const ANALYTICS_METHODS: (keyof AnalyticsService)[] = ['trackWelcomeShown', 'trackWelcomeCtaClicked', 'trackWelcomeLeft', 'trackWelcomeGuideOpened'];

describe('WelcomeComponent', () => {
    let component: WelcomeComponent;
    let analytics: MockedObject<AnalyticsService>;
    let onboardingState: MockedObject<OnboardingStateService>;
    let router: MockedObject<Router>;

    beforeEach(() => {
        analytics = spyObj<AnalyticsService>('AnalyticsService', ANALYTICS_METHODS);
        onboardingState = spyObj<OnboardingStateService>('OnboardingStateService', ['markWelcomeSeen']);
        onboardingState.markWelcomeSeen.mockReturnValue(Promise.resolve());
        router = spyObj<Router>('Router', ['navigate']);

        TestBed.configureTestingModule({
            declarations: [WelcomeComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: AnalyticsService, useValue: analytics },
                { provide: OnboardingStateService, useValue: onboardingState },
                { provide: Router, useValue: router },
                { provide: AuthService, useValue: spyObj<AuthService>('AuthService', ['login']) },
                { provide: FeaturesService, useValue: { isEnabled: () => false } }
            ]
        });

        component = TestBed.createComponent(WelcomeComponent).componentInstance;
    });

    it('fires welcome_shown on init', () => {
        component.ngOnInit();
        expect(analytics.trackWelcomeShown).toHaveBeenCalledTimes(1);
    });

    it('a provider tile opens the dialog on that provider', () => {
        component.onProvider('minio');
        expect(analytics.trackWelcomeCtaClicked).toHaveBeenCalledWith('provider', 'minio');
        expect(router.navigate).toHaveBeenCalledWith(['/s3-connections'], { queryParams: { openDialog: 'true', provider: 'minio' } });
    });

    it('a WebDAV server tile opens the WebDAV dialog on that server', () => {
        component.onWebDavServer('nextcloud');
        expect(analytics.trackWelcomeCtaClicked).toHaveBeenCalledWith('webdav', 'nextcloud');
        expect(router.navigate).toHaveBeenCalledWith(['/s3-connections'], { queryParams: { openDialog: 'true', connector: 'webdav', provider: 'nextcloud' } });
        expect(onboardingState.markWelcomeSeen).toHaveBeenCalled();
    });

    it('starts on S3, and switching to WebDAV counts as acting but reports nothing yet', () => {
        expect(component.kind).toBe('s3');

        component.chooseKind('webdav');

        expect(component.kind).toBe('webdav');
        expect(onboardingState.markWelcomeSeen).toHaveBeenCalled();
        expect(analytics.trackWelcomeCtaClicked).not.toHaveBeenCalled();
    });

    it('skip fires welcome_cta_clicked with cta=skip and navigates to s3-connections', () => {
        component.onSkip();
        expect(analytics.trackWelcomeCtaClicked).toHaveBeenCalledWith('skip', undefined);
        expect(router.navigate).toHaveBeenCalledWith(['/s3-connections']);
    });

    describe('the secondary CTA', () => {
        let open: Mock;
        let menu: {
            toggle: Mock;
        };

        beforeEach(() => {
            open = vi.spyOn(window, 'open').mockReturnValue(null);
            menu = { toggle: vi.fn() };
        });

        const pick = (provider: string) => component.guideItems[0].items!
            .find(item => item.automationId === `welcome-guide-${provider}`)!
            .command!({});

        it('asks which provider the keys are for before opening anything', () => {
            const event = new MouseEvent('click');
            component.onSetupGuide(menu, event);

            expect(menu.toggle).toHaveBeenCalledWith(event);
            expect(open).not.toHaveBeenCalled();
            expect(analytics.trackWelcomeCtaClicked).toHaveBeenCalledWith('secondary', undefined);
            expect(onboardingState.markWelcomeSeen).toHaveBeenCalled();
        });

        it('opens the guide for the provider picked', () => {
            pick('minio');

            expect(open).toHaveBeenCalledWith('https://streamvessel.com/minio-browser', '_blank', 'noopener,noreferrer');
            expect(analytics.trackWelcomeGuideOpened).toHaveBeenCalledWith('minio');
        });

        it('falls back to the AWS guide for a provider without one', () => {
            pick('other');

            expect(open).toHaveBeenCalledWith(DEFAULT_WELCOME_FLOW.setupGuideUrl, '_blank', 'noopener,noreferrer');
        });

        it('offers the providers the flow has a guide for, in the dialog\'s order, then Other', () => {
            const guided = Object.keys(DEFAULT_WELCOME_FLOW.setupGuides);
            expect(component.guideItems[0].items!.map(i => i.automationId)).toEqual(PROVIDER_TEMPLATES
                .filter(t => guided.includes(t.id) || t.id === 'other')
                .map(t => `welcome-guide-${t.id}`));
        });
    });

    describe('marking the page seen', () => {
        let now: number;

        beforeEach(() => {
            now = 0;
            vi.spyOn(performance, 'now').mockImplementation(() => now);
            vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
            vi.useFakeTimers();
        });

        afterEach(() => vi.useRealTimers());

        it('waits for a press or for time on screen, not for the page to render', () => {
            component.ngOnInit();
            now += SEEN_AFTER_MS - 1;
            vi.advanceTimersByTime(SEEN_AFTER_MS - 1);

            expect(onboardingState.markWelcomeSeen).not.toHaveBeenCalled();
        });

        it('marks it after enough time on screen', () => {
            component.ngOnInit();
            now += SEEN_AFTER_MS;
            vi.advanceTimersByTime(SEEN_AFTER_MS);

            expect(onboardingState.markWelcomeSeen).toHaveBeenCalledTimes(1);
        });

        it('marks it on a press, once', () => {
            component.ngOnInit();
            component.onProvider('aws');
            component.onSkip();
            now += SEEN_AFTER_MS;
            vi.advanceTimersByTime(SEEN_AFTER_MS);

            expect(onboardingState.markWelcomeSeen).toHaveBeenCalledTimes(1);
        });

        it('does not mark a page left before then', () => {
            component.ngOnInit();
            now += 1000;
            vi.advanceTimersByTime(1000);
            component.ngOnDestroy();
            vi.advanceTimersByTime(SEEN_AFTER_MS);

            expect(onboardingState.markWelcomeSeen).not.toHaveBeenCalled();
        });
    });

    describe('welcome_left', () => {
        let now: number;

        beforeEach(() => {
            now = 0;
            vi.spyOn(performance, 'now').mockImplementation(() => now);
            // A headed Karma window can be behind another one; the visit must start on screen.
            vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        });

        it('reports leaving without pressing anything when the tab closes', () => {
            component.ngOnInit();
            now += 3000;

            window.dispatchEvent(new Event('pagehide'));

            expect(analytics.trackWelcomeLeft).toHaveBeenCalledTimes(1);

            expect(analytics.trackWelcomeLeft).toHaveBeenCalledWith({
                reason: 'closed', visibleMs: 3000, openedVisible: 'visible', acted: false
            });
            component.ngOnDestroy();
            expect(analytics.trackWelcomeLeft).toHaveBeenCalledTimes(1);
        });

        it('reports a press before the app routes away from the page', () => {
            component.ngOnInit();
            now += 1200;

            component.onSkip();
            component.ngOnDestroy();

            expect(analytics.trackWelcomeLeft).toHaveBeenCalledTimes(1);

            expect(analytics.trackWelcomeLeft).toHaveBeenCalledWith(expect.objectContaining({
                reason: 'navigated', visibleMs: 1200, acted: true
            }));
        });
    });
});

describe('WelcomeComponent — the account line', () => {

    let fixture: ComponentFixture<WelcomeComponent>;
    let analytics: MockedObject<AnalyticsService>;
    let auth: MockedObject<AuthService>;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    function build(loginOff: boolean) {
        TestBed.resetTestingModule();
        analytics = spyObj<AnalyticsService>('AnalyticsService', ANALYTICS_METHODS);
        auth = spyObj<AuthService>('AuthService', ['login']);
        TestBed.configureTestingModule({
            declarations: [WelcomeComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: AnalyticsService, useValue: analytics },
                { provide: OnboardingStateService, useValue: { markWelcomeSeen: () => Promise.resolve() } },
                { provide: Router, useValue: spyObj<Router>('Router', ['navigate']) },
                { provide: AuthService, useValue: auth },
                { provide: FeaturesService, useValue: { isEnabled: (f: string) => f === 'DISABLE_LOGIN' && loginOff } },
            ]
        });
        fixture = TestBed.createComponent(WelcomeComponent);
        fixture.detectChanges();
    }

    it('offers a way in for someone who already has an account', () => {
        build(false);

        el('welcome-cta-sign-in')!.click();

        expect(auth.login).toHaveBeenCalled();
        expect(analytics.trackWelcomeCtaClicked).toHaveBeenCalledWith('sign-in', undefined);
    });

    it('says nothing about accounts where this build ships without login', () => {
        build(true);

        expect(el('welcome-cta-sign-in')).toBeFalsy();
    });
});

@Component({
    selector: 'app-test-step-one',
    template: '<button data-testid="test-step-one" (click)="stepper.next()">Next</button>',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
class TestStepOneComponent {
    constructor(readonly stepper: WelcomeStepper) { }
}

@Component({
    selector: 'app-test-step-two',
    template: '<button data-testid="test-step-two" (click)="stepper.next()">Next</button>',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
class TestStepTwoComponent {
    constructor(readonly stepper: WelcomeStepper) { }
}

describe('WelcomeComponent — the flow a build provides', () => {

    let fixture: ComponentFixture<WelcomeComponent>;
    let analytics: MockedObject<AnalyticsService>;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    function build(flow?: WelcomeFlow) {
        TestBed.resetTestingModule();
        analytics = spyObj<AnalyticsService>('AnalyticsService', ANALYTICS_METHODS);
        TestBed.configureTestingModule({
            declarations: [WelcomeComponent, TestStepOneComponent, TestStepTwoComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: AnalyticsService, useValue: analytics },
                { provide: OnboardingStateService, useValue: { markWelcomeSeen: () => Promise.resolve() } },
                { provide: Router, useValue: spyObj<Router>('Router', ['navigate']) },
                { provide: AuthService, useValue: spyObj<AuthService>('AuthService', ['login']) },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                ...(flow ? [{ provide: WELCOME_FLOW, useValue: flow }] : []),
            ]
        });
        fixture = TestBed.createComponent(WelcomeComponent);
        fixture.detectChanges();
    }

    it('runs today\'s flow when the build provides none', () => {
        build();

        expect(fixture.componentInstance.flow).toBe(DEFAULT_WELCOME_FLOW);
        expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Stream Vessel is installed');
        expect(el('welcome-cta-sign-in')).toBeTruthy();
    });

    it('says what the provided flow says', () => {
        build({ ...DEFAULT_WELCOME_FLOW, title: 'Welcome aboard', skipLabel: 'Later' });

        expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Welcome aboard');
        expect(el('welcome-cta-skip')!.textContent).toBe('Later');
    });

    it('hides the sign-in path when the flow does, though this build has login', () => {
        build({ ...DEFAULT_WELCOME_FLOW, signIn: null });

        expect(el('welcome-cta-sign-in')).toBeFalsy();
        expect(el('welcome-cta-skip')).toBeTruthy();
    });

    it('opens the flow\'s setup guide straight away when it has none per provider', () => {
        build({ ...DEFAULT_WELCOME_FLOW, setupGuideUrl: 'https://example.test/keys', setupGuides: {} });
        const open = vi.spyOn(window, 'open').mockReturnValue(null);

        el('welcome-cta-secondary')!.click();

        expect(open).toHaveBeenCalledWith('https://example.test/keys', '_blank', 'noopener,noreferrer');
        expect(analytics.trackWelcomeGuideOpened).toHaveBeenCalledWith();
    });

    it('asks only about the providers the flow has a guide for', () => {
        build({ ...DEFAULT_WELCOME_FLOW, setupGuides: { r2: 'https://example.test/r2' } });

        expect(fixture.componentInstance.guideItems[0].items!.map(i => i.label)).toEqual(['Cloudflare R2', 'Other…']);
    });

    it('shows each added step in turn, then the page with the calls to action', () => {
        build({ ...DEFAULT_WELCOME_FLOW, steps: [TestStepOneComponent, TestStepTwoComponent] });

        expect(el('welcome-cta-skip')).toBeFalsy();
        el('test-step-one')!.click();
        fixture.detectChanges();
        expect(el('test-step-one')).toBeFalsy();
        expect(el('welcome-cta-skip')).toBeFalsy();
        el('test-step-two')!.click();
        fixture.detectChanges();

        expect(el('test-step-two')).toBeFalsy();
        expect(el('welcome-cta-skip')).toBeTruthy();
        expect(analytics.trackWelcomeShown).toHaveBeenCalledTimes(1);
    });

    it('counts moving past a step as acting', () => {
        build({ ...DEFAULT_WELCOME_FLOW, steps: [TestStepOneComponent] });

        el('test-step-one')!.click();
        fixture.destroy();

        expect(analytics.trackWelcomeLeft).toHaveBeenCalledTimes(1);

        expect(analytics.trackWelcomeLeft).toHaveBeenCalledWith(expect.objectContaining({ acted: true }));
    });
});

describe('WelcomeComponent — S3 and WebDAV', () => {

    let fixture: ComponentFixture<WelcomeComponent>;
    let router: MockedObject<Router>;

    const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

    const target = environment.target;
    afterEach(() => environment.target = target);

    /** On the extension unless told otherwise: it saves connections on the device, as WebDAV needs. */
    function build(webdavOn: boolean, on = 'extension'): void {
        environment.target = on;
        TestBed.resetTestingModule();
        router = spyObj<Router>('Router', ['navigate']);
        TestBed.configureTestingModule({
            declarations: [WelcomeComponent, ProviderTilesComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ANALYTICS_METHODS) },
                { provide: OnboardingStateService, useValue: { markWelcomeSeen: () => Promise.resolve() } },
                { provide: Router, useValue: router },
                { provide: AuthService, useValue: spyObj<AuthService>('AuthService', ['login']) },
                { provide: FeaturesService, useValue: { isEnabled: (f: string) => f === 'WEBDAV' && webdavOn } },
            ]
        });
        fixture = TestBed.createComponent(WelcomeComponent);
        fixture.detectChanges();
    }

    it('opens on the S3 services, with the choice of WebDAV beside them', () => {
        build(true);

        expect(el('welcome-kind-s3')!.getAttribute('aria-pressed')).toBe('true');
        expect(el('provider-tile-minio')).toBeTruthy();
        expect(el('provider-tile-nextcloud')).toBeNull();
    });

    it('shows the WebDAV servers once WebDAV is picked, and a server opens its dialog', () => {
        build(true);

        el('welcome-kind-webdav')!.click();
        fixture.detectChanges();

        expect(el('welcome-kind-webdav')!.getAttribute('aria-pressed')).toBe('true');
        expect(el('provider-tile-minio')).toBeNull();
        expect(el('provider-tile-generic')!.textContent!.trim()).toBe('Other…');
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        el('welcome-cta-webdav-guide')!.click();
        expect(open).toHaveBeenCalledWith('https://streamvessel.com/webdav-browser#connect', '_blank', 'noopener,noreferrer');
        el('provider-tile-synology')!.click();
        expect(router.navigate).toHaveBeenCalledWith(['/s3-connections'], { queryParams: { openDialog: 'true', connector: 'webdav', provider: 'synology' } });
    });

    it('offers S3 alone where the app cannot save a WebDAV connection', () => {
        build(true, 'web');

        expect(el('welcome-kind-webdav')).toBeNull();
        expect(el('provider-tile-aws')).toBeTruthy();
    });

    it('offers S3 alone where the build has no WebDAV', () => {
        build(false);

        expect(el('welcome-kind-webdav')).toBeNull();
        expect(el('welcome-kind-s3')).toBeNull();
        expect(el('provider-tile-aws')).toBeTruthy();
    });
});
