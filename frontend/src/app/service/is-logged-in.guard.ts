import { CanActivateChildFn, CanActivateFn } from '@angular/router';
import { Injector, inject } from "@angular/core";
import { Observable, of, switchMap, tap } from "rxjs";
import { AuthService } from "./auth.service";
import { ConsoleWatcher } from "./console-watcher";

export const isLoggedInGuard: CanActivateFn = (route, state) => {
    console.log('isLoggedInGuard: checking if the user logged in')
    console.log({route, state})
    return requireSignIn(inject(AuthService), state.url, inject(Injector));
}

/** Signed in, and, in a provider's console-session install, as the console's user. */
function requireSignIn(authService: AuthService, url: string, injector: Injector): Observable<boolean> {
    return authService.isUserLoggedIn().pipe(
        tap((status) => {
            if (status === false)
                authService.login(url, 'forced');
        }),
        // Resolved only for a signed-in user: a signed-out one has nothing to confirm.
        switchMap(status => status ? injector.get(ConsoleWatcher).confirm(url) : of(false)),
    );
}

/** The path a public link's page lives at, under the app's root route. */
export const PUBLIC_LINK_PATH = 'p';

/**
 * The signed-in check of the app's root route, with one way past it: a public link's page,
 * which anyone holding the link may open. Everything else under the route still asks.
 */
export const signedInOrPublicLinkGuard: CanActivateFn = (route, state) =>
    isPublicLinkUrl(state.url) ? true : isLoggedInGuard(route, state);

/** Whether a router URL is a public link's page: its first segment is exactly `p`. */
export function isPublicLinkUrl(url: string): boolean {
    return url.split(/[?#]/)[0].split('/').filter(Boolean)[0] === PUBLIC_LINK_PATH;
}

/**
 * The same check on every navigation between the root route's children. `canActivate` runs only
 * when the parent route activates, so a visitor who came in signed out through a public link
 * would otherwise reach the rest of the app unchecked. A session already known to be signed in
 * costs no request.
 */
export const signedInOrPublicLinkChildGuard: CanActivateChildFn = (route, state) => {
    if (isPublicLinkUrl(state.url)) {
        return true;
    }
    const authService = inject(AuthService);
    const injector = inject(Injector);
    // A page reached signed in (say from a public link) still checks the console's user once.
    return authService.isSignInConfirmed() && injector.get(ConsoleWatcher).settled()
        ? true : requireSignIn(authService, state.url, injector);
};
