import { Component, ElementRef, Type, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { LayoutService } from "./service/app.layout.service";
import { AuthService } from "../service/auth.service";
import { FeaturesService } from '../service/features.service';
import { loginAvailable } from '../service/login-availability';
import { TOPBAR_ITEMS, contributed } from '../extension-points/extension-points';
import { BrandingService } from '../service/server-config/branding.service';
import { Branding } from '../service/server-config/branding';
import { ServerFeatures } from '../service/server-config/server-features.service';
import { Router } from '@angular/router';
import { isPublicLinkUrl } from '../service/is-logged-in.guard';
import { MenuItem } from 'primeng/api';
import { logoSrc } from './logo';
import { COLOR_SCHEME_SETTINGS, ColorSchemeService, ColorSchemeSetting } from '../service/color-scheme.service';

@Component({
    selector: 'app-topbar',
    templateUrl: './app.topbar.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AppTopBarComponent {

    @ViewChild('menubutton') menuButton!: ElementRef;

    @ViewChild('topbarmenubutton') topbarMenuButton!: ElementRef;

    @ViewChild('topbarmenu') menu!: ElementRef;
    signedIn$ = this.authService.signedIn$;
    email$ = this.authService.signedInEmail$;

    readonly topbarItems: Type<unknown>[] = contributed(inject(TOPBAR_ITEMS, { optional: true }));
    loginAvailable = loginAvailable(this.features)

    private readonly brandingService = inject(BrandingService);
    private readonly server = inject(ServerFeatures);
    private readonly router = inject(Router);
    readonly scheme = inject(ColorSchemeService);
    readonly logoSrc = logoSrc;
    readonly labels: Record<ColorSchemeSetting, string> = { light: 'Light', dark: 'Dark', system: 'System' };
    readonly icons: Record<ColorSchemeSetting, string> = { light: 'pi-sun', dark: 'pi-moon', system: 'pi-desktop' };
    readonly schemeItems: MenuItem[] = COLOR_SCHEME_SETTINGS.map(setting => ({
        id: setting,
        label: this.labels[setting],
        icon: `pi ${this.icons[setting]}`,
        command: () => void this.scheme.set(setting),
    }));

    constructor(public layoutService: LayoutService, public authService: AuthService,
                private features: FeaturesService) { }

    /** A provider's dedicated install, where a signed-out user gets no menu. */
    get dedicated(): boolean {
        return this.server.dedicatedInstall();
    }

    /**
     * Where Back to console goes, or null where it is not shown: in every install but a provider's;
     * on a public link's page, whose visitor did not come from the console; and on the sign-in
     * page, which carries the same link under its message.
     */
    get consoleLink(): string | null {
        const url = this.branding?.consoleUrl ?? null;
        if (!url) return null;
        const path = this.router.url.split(/[?#]/)[0];
        return isPublicLinkUrl(path) || path === '/login' ? null : url;
    }

    /** The bar's own links to Connections and Explorer: not on the sign-in page or a public link's. */
    get navShown(): boolean {
        const path = this.router.url.split(/[?#]/)[0];
        return !isPublicLinkUrl(path) && path !== '/login';
    }

    logoFailed(url: string): void {
        this.brandingService.logoFailed(url);
    }

    /** A provider's dedicated install: its logo or name, and the way back to its console. */
    get branding(): Branding | null {
        return this.brandingService.branding;
    }

    signOut() {
        this.authService.logout()
    }
}
