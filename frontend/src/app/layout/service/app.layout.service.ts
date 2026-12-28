import { Injectable } from '@angular/core';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Observable, Subject } from 'rxjs';
import { map, shareReplay } from 'rxjs/operators';

// 767.98 not 767: fractional viewport widths must not fall between this and the 768px side.
export const NARROW_SCREEN_QUERY = '(max-width: 767.98px)';

const TOUCH_PRIMARY_QUERY = '(pointer: coarse) and (hover: none)';
const PHONE_MAX_SHORT_EDGE_PX = 768;

export interface AppConfig {
    inputStyle: string;
    ripple: boolean;
    menuMode: string;
}

interface LayoutState {
    staticMenuDesktopInactive: boolean;
    overlayMenuActive: boolean;
    profileSidebarVisible: boolean;
    staticMenuMobileActive: boolean;
    menuHoverActive: boolean;
}

@Injectable({
    providedIn: 'root',
})
export class LayoutService {

    config: AppConfig = {
        ripple: false,
        inputStyle: 'outlined',
        menuMode: 'overlay',
    };

    state: LayoutState = {
        staticMenuDesktopInactive: false,
        overlayMenuActive: false,
        profileSidebarVisible: false,
        staticMenuMobileActive: false,
        menuHoverActive: false
    };

    private overlayOpen = new Subject<any>();

    overlayOpen$ = this.overlayOpen.asObservable();

    private menuOpened = new Subject<void>();

    /** The sidebar menu came on screen. */
    menuOpened$ = this.menuOpened.asObservable();

    readonly isNarrow$: Observable<boolean> = this.breakpointObserver
        .observe(NARROW_SCREEN_QUERY)
        .pipe(
            map(result => result.matches),
            shareReplay({ bufferSize: 1, refCount: true }),
        );

    readonly isPhone: boolean = detectPhone();

    constructor(private breakpointObserver: BreakpointObserver) {
    }

    onMenuToggle() {
        if (this.isOverlay()) {
            this.state.overlayMenuActive = !this.state.overlayMenuActive;
            if (this.state.overlayMenuActive) {
                this.overlayOpen.next(null);
            }
        }

        if (this.isDesktop()) {
            this.state.staticMenuDesktopInactive = !this.state.staticMenuDesktopInactive;
        }
        else {
            this.state.staticMenuMobileActive = !this.state.staticMenuMobileActive;

            if (this.state.staticMenuMobileActive) {
                this.overlayOpen.next(null);
            }
        }

        // A toggle always flips the flag menuVisible reads, so visible now means it just opened.
        if (this.menuVisible()) {
            this.menuOpened.next();
        }
    }

    /** The flag that puts the overlay sidebar on screen at this width, as `_responsive.scss` reads them. */
    private menuVisible(): boolean {
        return this.isDesktop() ? this.state.overlayMenuActive : this.state.staticMenuMobileActive;
    }

    showProfileSidebar() {
        this.state.profileSidebarVisible = !this.state.profileSidebarVisible;
        if (this.state.profileSidebarVisible) {
            this.overlayOpen.next(null);
        }
    }

    isOverlay() {
        return this.config.menuMode === 'overlay';
    }

    isDesktop() {
        return window.innerWidth > 991;
    }

    isMobile() {
        const uagent = navigator.userAgent;
        return !!(uagent.match(/Android/i) || uagent.match(/webOS/i) || uagent.match(/iPhone/i) || uagent.match(/iPad/i) || uagent.match(/iPod/i) || uagent.match(/BlackBerry/i) || uagent.match(/Windows Phone/i))
    }

}

// Screen, not viewport: a phone asked for the desktop site reports a wide viewport and a
// desktop user agent, and changes neither its pointer nor its screen.
export function isPhoneScreen(touchPrimary: boolean, shortEdgePx: number): boolean {
    return touchPrimary && shortEdgePx > 0 && shortEdgePx < PHONE_MAX_SHORT_EDGE_PX;
}

function detectPhone(): boolean {
    return isPhoneScreen(
        window.matchMedia(TOUCH_PRIMARY_QUERY).matches,
        Math.min(window.screen.width, window.screen.height));
}
