import { EnvironmentInjector, inject } from '@angular/core';
import { AppMenu } from './runtime/app-menu';

/**
 * Starts the desktop menu bar once the root component is drawn: an `APP_BOOTSTRAP_LISTENER`
 * factory (`app.module.ts`), which Angular calls right after the first render. Not earlier: a pick
 * made before the page is drawn has no toast to answer it (MessageService drops a message no toast
 * hears), which on Windows, where startup is slower, was every pick made as soon as the menu showed.
 * Not later, when SvModule loads: the sign-in page and whatever shows before the first lazy route
 * would otherwise get an empty View menu and a File menu holding only Exit.
 *
 * The service lives with the explorer's keys, whose tables it reads, so it is reached through
 * `import()` and stays out of the initial bundle (as `RoutingService.routeAfterLogin$` does). Every
 * host without a menu bar stops at `available`.
 */
export function startAppMenu(): () => void {
    if (!inject(AppMenu).available) {
        return () => undefined;
    }
    const injector = inject(EnvironmentInjector);
    return () => void import('../sv/storage-manager/common/keyboard/app-menu.service')
        .then(({ AppMenuService }) => injector.get(AppMenuService).start());
}
