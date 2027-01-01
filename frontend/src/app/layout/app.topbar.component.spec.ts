import type { Mock, MockedObject } from 'vitest';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { AppTopBarComponent } from './app.topbar.component';
import { LayoutService } from './service/app.layout.service';
import { AuthService } from '../service/auth.service';
import { FeaturesService } from '../service/features.service';
import { environment } from '../../environments/environment';
import { ServerConfigStateService } from '../service/server-config/server-config-state.service';
import { configServing, dedicatedInstall } from '../service/server-config/server-features.testing';
import { BrandingService } from '../service/server-config/branding.service';
import { Branding } from '../service/server-config/branding';
import { ColorSchemeService, ColorSchemeSetting } from '../service/color-scheme.service';
import { spyObj } from '../../testing/spy-obj';
import { Router } from '@angular/router';

describe('AppTopBarComponent', () => {
    let fixture: ComponentFixture<AppTopBarComponent>;
    let host: HTMLElement;
    let authService: MockedObject<AuthService>;
    let signedIn$: BehaviorSubject<boolean>;
    let email$: BehaviorSubject<string | null>;
    let features: Record<string, boolean>;
    let scheme: {
        setting: ColorSchemeSetting;
        dark: boolean;
        set: Mock;
    };

    const wasTarget = environment.target;

    function createComponent(): void {
        fixture = TestBed.createComponent(AppTopBarComponent);
        host = fixture.nativeElement as HTMLElement;
        fixture.detectChanges();
    }

    function find(testId: string): HTMLElement | null {
        return host.querySelector(`[data-testid="${testId}"]`);
    }

    beforeEach(() => {
        features = { DISABLE_LOGIN: false };
        scheme = { setting: 'system', dark: false, set: vi.fn().mockResolvedValue(undefined) };
        signedIn$ = new BehaviorSubject<boolean>(false);
        email$ = new BehaviorSubject<string | null>(null);
        authService = spyObj<AuthService>('AuthService', ['logout', 'login'], { signedIn$: signedIn$.asObservable(), signedInEmail$: email$.asObservable() });

        TestBed.configureTestingModule({
            declarations: [AppTopBarComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: LayoutService, useValue: { state: {}, onMenuToggle: () => { }, showProfileSidebar: () => { } } },
                { provide: AuthService, useValue: authService },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => !!features[flag] } },
                { provide: ColorSchemeService, useValue: scheme },
            ],
        });
    });

    afterEach(() => {
        environment.target = wasTarget;
    });

    it('offers the account controls on a packaged build, once there is an account', () => {
        environment.target = 'extension';
        createComponent();
        signedIn$.next(true);
        fixture.detectChanges();

        expect(find('topbar-account')).toBeTruthy();
    });

    it('offers them on the web build too', () => {
        environment.target = 'web';
        createComponent();
        signedIn$.next(true);
        fixture.detectChanges();

        expect(find('topbar-account')).toBeTruthy();
    });

    it('shows nothing at all while signed out', () => {
        environment.target = 'extension';
        createComponent();

        expect(find('topbar-account')).toBeFalsy();
        expect(find('topbar-account-toggle')).toBeFalsy();
    });

    it('offers nothing when this target ships without login', () => {
        features['DISABLE_LOGIN'] = true;
        createComponent();
        signedIn$.next(true);
        fixture.detectChanges();

        expect(find('topbar-account')).toBeFalsy();
    });

    it('follows the signed-in state without a reload', () => {
        environment.target = 'extension';
        createComponent();

        signedIn$.next(true);
        fixture.detectChanges();
        expect(find('topbar-sign-out'), 'signing in brings the menu').toBeTruthy();

        signedIn$.next(false);
        fixture.detectChanges();
        expect(find('topbar-sign-out'), 'and signing out takes it away').toBeFalsy();
        expect(find('topbar-email'), 'no address while signed out').toBeFalsy();
    });

    it('shows the signed-in address', () => {
        environment.target = 'extension';
        createComponent();

        signedIn$.next(true);
        email$.next('user@example.com');
        fixture.detectChanges();

        expect(find('topbar-email')?.textContent?.trim()).toBe('user@example.com');
    });

    it('signs out through the service', () => {
        environment.target = 'extension';
        createComponent();
        signedIn$.next(true);
        fixture.detectChanges();

        find('topbar-sign-out')!.click();

        expect(authService.logout).toHaveBeenCalled();
    });

    it('shows Stream Vessel\'s own logo and no console link in a shared install', () => {
        TestBed.inject(ServerConfigStateService).set(configServing({}));
        createComponent();

        expect(host.querySelector('img[src="assets/layout/images/sv-logo-refined.svg"]')).toBeTruthy();
        expect(find('topbar-brand-logo')).toBeNull();
        expect(find('topbar-back-to-console')).toBeNull();
    });

    it('links Connections and Explorer from the bar itself', () => {
        createComponent();

        const nav = find('topbar-nav')!;
        expect(nav).not.toBeNull();
        expect(nav.getAttribute('aria-label')).toBe('Main');
        expect(find('topbar-nav-connections')!.getAttribute('routerLink')).toBe('/s3-connections');
        expect(find('topbar-nav-connections')!.textContent!.trim()).toBe('Connections');
        expect(find('topbar-nav-explorer')!.getAttribute('routerLink')).toBe('/s3-explorer');
    });

    it('leaves the bar\'s links off the sign-in page', () => {
        vi.spyOn(TestBed.inject(Router), 'url', 'get').mockReturnValue('/login');
        createComponent();

        expect(find('topbar-nav')).toBeNull();
    });

    it('keeps the menu for a signed-out user everywhere else', () => {
        for (const state of [configServing({}), { kind: 'older' as const }]) {
            TestBed.inject(ServerConfigStateService).set(state);
            createComponent();
            expect(find('topbar-menu-toggle')!.classList).not.toContain('hidden');
            fixture.destroy();
        }
    });

    describe('with a provider\'s branding', () => {
        const ACME: Branding = {
            name: 'Acme Cloud', logoUrl: 'https://acme.example/logo.svg', primary: null, accent: null,
            consoleUrl: 'https://console.acme.example/',
        };
        let brandingService: { branding: Branding | null; logoFailed: Mock };

        beforeEach(() => {
            brandingService = { branding: ACME, logoFailed: vi.fn() };
            TestBed.overrideProvider(BrandingService, { useValue: brandingService });
        });

        it('shows the logo and the way back to the console in place of its own logo', () => {
            createComponent();

            expect(find('topbar-brand-logo')?.getAttribute('alt')).toBe('Acme Cloud');
            expect(host.querySelector('img[src="assets/layout/images/sv-logo-refined.svg"]')).toBeNull();
            expect(find('topbar-back-to-console')?.getAttribute('href')).toBe('https://console.acme.example/');
        });

        it('reports a logo the browser could not load, and shows the name where there is no logo', () => {
            createComponent();
            find('topbar-brand-logo')!.dispatchEvent(new Event('error'));
            expect(brandingService.logoFailed).toHaveBeenCalledWith(ACME.logoUrl);

            brandingService.branding = { ...ACME, logoUrl: null };
            fixture.detectChanges();
            expect(find('topbar-brand-name')?.textContent).toBe('Acme Cloud');
        });

        it('offers no menu on a dedicated install while signed out, and the menu once signed in', () => {
            TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
            createComponent();
            expect(find('topbar-menu-toggle')!.classList).toContain('hidden');

            signedIn$.next(true);
            fixture.detectChanges();
            expect(find('topbar-menu-toggle')!.classList).not.toContain('hidden');
        });
    });

    it('offers the theme setting on every build, signed in or not', () => {
        createComponent();

        const button = find('topbar-color-scheme')!;
        expect(button.getAttribute('aria-label')).toBe('Theme: System');
        expect(button.querySelector('i')!.className).toContain('pi-desktop');

        const component = fixture.componentInstance;
        expect(component.schemeItems.map(item => item.label)).toEqual(['Light', 'Dark', 'System']);
        component.schemeItems[1].command!({});
        expect(scheme.set).toHaveBeenCalledWith('dark');

        scheme.setting = 'dark';
        fixture.detectChanges();
        expect(button.getAttribute('aria-label')).toBe('Theme: Dark');
        expect(button.querySelector('i')!.className).toContain('pi-moon');
    });

    it('draws the logo for the scheme on screen', () => {
        createComponent();
        const logo = () => host.querySelector('.layout-topbar-logo img')!.getAttribute('src');
        expect(logo()).toBe('assets/layout/images/sv-logo-refined.svg');

        scheme.dark = true;
        fixture.detectChanges();
        expect(logo()).toBe('assets/layout/images/sv-logo-refined-dark.svg');
    });
});
