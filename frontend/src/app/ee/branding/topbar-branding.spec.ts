import type { Mock, MockedObject } from 'vitest';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { AppTopBarComponent } from '../../layout/app.topbar.component';
import { LayoutService } from '../../layout/service/app.layout.service';
import { AuthService } from '../../service/auth.service';
import { FeaturesService } from '../../service/features.service';
import { ServerConfigStateService } from '../../service/server-config/server-config-state.service';
import { dedicatedInstall } from '../../service/server-config/server-features.testing';
import { Router } from '@angular/router';
import { ColorSchemeService, ColorSchemeSetting } from '../../service/color-scheme.service';
import { EeModule } from '../ee.module';
import { spyObj } from '../../../testing/spy-obj';

// The app's topbar with this folder's real branding behind it.
describe('the topbar of a storage provider\'s dedicated install', () => {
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
            imports: [EeModule],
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

    it('shows a provider\'s logo and the way back to its console in its dedicated install', () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
        createComponent();

        expect(find('topbar-brand-logo')?.getAttribute('src')).toBe('https://acme.example/logo.svg');
        expect(find('topbar-brand-logo')?.getAttribute('alt')).toBe('Acme Cloud');
        expect(host.querySelector('img[src="assets/layout/images/sv-logo-refined.svg"]')).toBeNull();
        expect(find('topbar-back-to-console')?.getAttribute('href')).toBe('https://console.acme.example/');
        expect(find('topbar-back-to-console')?.textContent).toContain('Back to console');
    });

    it('offers no menu on a provider\'s install while signed out, and the menu once signed in', () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
        createComponent();

        expect(find('topbar-menu-toggle')!.classList).toContain('hidden');

        signedIn$.next(true);
        fixture.detectChanges();
        expect(find('topbar-menu-toggle')!.classList).not.toContain('hidden');
    });

    for (const url of ['/login', '/p/abc123?x=1']) {
        it(`leaves Back to console out of ${url}, which has its own or whose visitor did not come from the console`, () => {
            TestBed.overrideProvider(Router, { useValue: { url } });
            TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
            createComponent();

            expect(find('topbar-back-to-console')).toBeNull();
            expect(find('topbar-brand-logo')).not.toBeNull();
        });
    }

    it('shows the name in place of a logo the browser could not load', () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
        createComponent();

        find('topbar-brand-logo')!.dispatchEvent(new Event('error'));
        fixture.detectChanges();

        expect(find('topbar-brand-logo')).toBeNull();
        expect(find('topbar-brand-name')?.textContent).toBe('Acme Cloud');
    });

    it('shows a provider\'s name where it gave no logo', () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall('console-session', { name: 'Acme Cloud' }));
        createComponent();

        expect(find('topbar-brand-name')?.textContent).toBe('Acme Cloud');
        expect(find('topbar-back-to-console')).toBeNull();
    });
});
