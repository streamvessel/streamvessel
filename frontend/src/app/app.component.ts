import { Component, DestroyRef, NgZone, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { filter, pairwise, take } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { clearStaleToastsOnNavigation, StaleToasts } from './service/stale-toasts';
import { AuthService } from './service/auth.service';
import { AuthTokenService } from './service/auth-token.service';
import { redrawAfterOverlayListeners } from './service/overlay-redraw';
import { ServerConfigStateService } from './service/server-config/server-config-state.service';
import { isPublicLinkUrl } from './service/is-logged-in.guard';
import { packagedApp } from './service/target';

@Component({
    selector: 'app-root',
    templateUrl: './app.component.html',
    styles: [":host {" +
            "  position: absolute;" +
            "  left: 0;" +
            "  right: 0;" +
            "  bottom: 0;" +
            "  top: 0;" +
            "}"],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AppComponent implements OnInit {
    staleToasts?: StaleToasts;
    /**
     * Until the first navigation settles, the outlet is empty while the guards read storage and
     * the route's code loads: the top bar's outline (index.html's, `.sv-app-shell`) stands there,
     * so the window is never blank between the page's first paint and the app's.
     */
    starting = true;

    constructor(
        private tokens: AuthTokenService,
        private authService: AuthService,
        private router: Router,
        private destroyRef: DestroyRef,
        private messageService: MessageService,
        private zone: NgZone,
        private serverConfig: ServerConfigStateService,
    ) { }

    /** The web app with nothing to go by for what the server serves; never on a public link's page. */
    get serverUnreachable(): boolean {
        return !packagedApp() && this.serverConfig.state.kind === 'unreachable' && !isPublicLinkUrl(location.pathname);
    }

    /**
     * The URL the app was opened on, read before the first navigation. That navigation runs behind
     * the "Can't reach" screen and its failed sign-in check sends a signed-in user to /login, so
     * once the server answers the app returns here.
     */
    private readonly requestedUrl = location.pathname + location.search + location.hash;

    ngOnInit() {
        this.serverConfig.state$
            .pipe(pairwise(), takeUntilDestroyed(this.destroyRef))
            .subscribe(([before, now]) => {
                // A public link's first navigation was never held, and its visitor may have moved on.
                if (!packagedApp() && before.kind === 'unreachable' && now.kind !== 'unreachable'
                    && !isPublicLinkUrl(this.requestedUrl)) {
                    // The held navigation's failed sign-in check saved a path and a 'forced' source.
                    this.authService.takeSavedRequestPath();
                    this.authService.clearLoginSource();
                    this.authService.recheckSession();
                    void this.router.navigateByUrl(this.requestedUrl);
                }
            });

        this.tokens.invalidated$
            .pipe(takeUntilDestroyed(this.destroyRef))
            // login() remembers this page, so signing back in returns here.
            .subscribe(() => this.authService.login(this.router.url, 'forced'));

        this.router.events.pipe(
            filter(event => event instanceof NavigationEnd || event instanceof NavigationCancel || event instanceof NavigationError),
            take(1),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => this.starting = false);

        this.staleToasts = clearStaleToastsOnNavigation(this.router, this.messageService);
        this.destroyRef.onDestroy(() => this.staleToasts.unsubscribe());

        this.destroyRef.onDestroy(redrawAfterOverlayListeners(this.zone, window));
    }
}
