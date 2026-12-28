import { Component, ElementRef, OnDestroy, Renderer2, Type, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter, Subscription } from 'rxjs';
import { LayoutService } from "./service/app.layout.service";
import { AppSidebarComponent } from "./app.sidebar.component";
import { AppTopBarComponent } from './app.topbar.component';
import { SHELL_BANNERS, contributed } from '../extension-points/extension-points';
import { isPublicLinkUrl } from '../service/is-logged-in.guard';

@Component({
    selector: 'app-layout',
    templateUrl: './app.layout.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AppLayoutComponent implements OnDestroy {

    readonly banners: Type<unknown>[] = contributed(inject(SHELL_BANNERS, { optional: true }));

    overlayMenuOpenSubscription: Subscription;

    menuOutsideClickListener: any;

    profileMenuOutsideClickListener: any;

    @ViewChild(AppSidebarComponent) appSidebar!: AppSidebarComponent;

    @ViewChild(AppTopBarComponent) appTopbar!: AppTopBarComponent;

    @ViewChild('main', { static: true }) main!: ElementRef<HTMLElement>;

    constructor(public layoutService: LayoutService, public renderer: Renderer2, public router: Router) {
        this.overlayMenuOpenSubscription = this.layoutService.overlayOpen$.subscribe(() => {
            if (!this.menuOutsideClickListener) {
                this.menuOutsideClickListener = this.renderer.listen('document', 'click', event => {
                    const isOutsideClicked = !(this.appSidebar.el.nativeElement.isSameNode(event.target) || this.appSidebar.el.nativeElement.contains(event.target)
                        || this.appTopbar.menuButton.nativeElement.isSameNode(event.target) || this.appTopbar.menuButton.nativeElement.contains(event.target));

                    if (isOutsideClicked) {
                        this.hideMenu();
                    }
                });
            }

            // The profile menu renders only where login is available, so its ViewChilds
            // are undefined elsewhere. Skip registering the listener entirely there.
            if (!this.profileMenuOutsideClickListener && this.appTopbar.menu && this.appTopbar.topbarMenuButton) {
                this.profileMenuOutsideClickListener = this.renderer.listen('document', 'click', event => {
                    // Signing out removes both while this listener is still registered.
                    const menu = this.appTopbar.menu?.nativeElement;
                    const button = this.appTopbar.topbarMenuButton?.nativeElement;
                    if (!menu || !button) return;
                    const isOutsideClicked = !(menu.isSameNode(event.target) || menu.contains(event.target)
                        || button.isSameNode(event.target) || button.contains(event.target));

                    if (isOutsideClicked) {
                        this.hideProfileMenu();
                    }
                });
            }

            if (this.layoutService.state.staticMenuMobileActive) {
                this.blockBodyScroll();
            }
        });

        this.updateSkipLabel();
        this.router.events.pipe(filter(event => event instanceof NavigationEnd))
            .subscribe(() => {
                this.updateSkipLabel();
                this.hideMenu();
                this.hideProfileMenu();
            });
    }

    hideMenu() {
        this.layoutService.state.overlayMenuActive = false;
        this.layoutService.state.staticMenuMobileActive = false;
        this.layoutService.state.menuHoverActive = false;
        if (this.menuOutsideClickListener) {
            this.menuOutsideClickListener();
            this.menuOutsideClickListener = null;
        }
        this.unblockBodyScroll();
    }

    hideProfileMenu() {
        this.layoutService.state.profileSidebarVisible = false;
        if (this.profileMenuOutsideClickListener) {
            this.profileMenuOutsideClickListener();
            this.profileMenuOutsideClickListener = null;
        }
    }

    blockBodyScroll(): void {
        if (document.body.classList) {
            document.body.classList.add('blocked-scroll');
        }
        else {
            document.body.className += ' blocked-scroll';
        }
    }

    unblockBodyScroll(): void {
        if (document.body.classList) {
            document.body.classList.remove('blocked-scroll');
        }
        else {
            document.body.className = document.body.className.replace(new RegExp('(^|\\b)' +
                'blocked-scroll'.split(' ').join('|') + '(\\b|$)', 'gi'), ' ');
        }
    }

    /** Set per navigation rather than read off the router on every change-detection pass. */
    skipLabel = 'Skip to content';

    /**
     * A public link's page, which a visitor without an account opens: the app's menu leads
     * only to pages that ask them to sign in, so the shell leaves it out there.
     */
    publicLinkPage = false;

    private updateSkipLabel(): void {
        this.skipLabel = this.router.url.startsWith('/s3-explorer') ? 'Skip to files' : 'Skip to content';
        this.publicLinkPage = isPublicLinkUrl(this.router.url);
    }

    /**
     * Lands on a file list itself where there is one, so the arrow keys work at once: the
     * focused pane's, and in the Explorer view its file list rather than its folder tree.
     * Anywhere else, on the page's content. The list's selector is spelled out rather than
     * imported: the explorer is lazy-loaded.
     */
    skipToContent(event: Event): void {
        event.preventDefault();
        const main = this.main.nativeElement;
        const lists = Array.from(main.querySelectorAll<HTMLElement>('table[data-keyboard-list]'))
            .filter(list => list.getClientRects().length);
        const target = lists.find(list => list.closest('.focused-pane app-file-list'))
            ?? lists.find(list => list.closest('.focused-pane'))
            ?? lists.find(list => list.closest('app-file-list'))
            ?? lists[0]
            ?? main;
        target.focus();
    }

    get containerClass() {
        return {
            'layout-overlay': this.layoutService.config.menuMode === 'overlay',
            'layout-static': this.layoutService.config.menuMode === 'static',
            'layout-static-inactive': this.layoutService.state.staticMenuDesktopInactive && this.layoutService.config.menuMode === 'static',
            'layout-overlay-active': this.layoutService.state.overlayMenuActive,
            'layout-mobile-active': this.layoutService.state.staticMenuMobileActive,
            'p-input-filled': this.layoutService.config.inputStyle === 'filled',
            'p-ripple-disabled': !this.layoutService.config.ripple,
            'layout-public-link': this.publicLinkPage,
        }
    }

    ngOnDestroy() {
        if (this.overlayMenuOpenSubscription) {
            this.overlayMenuOpenSubscription.unsubscribe();
        }

        if (this.menuOutsideClickListener) {
            this.menuOutsideClickListener();
        }
    }
}
