import { Injectable, Injector } from '@angular/core';
import { catchError, from, map, of, switchMap } from 'rxjs';
import { AuthService } from "./auth.service";
import { Router } from '@angular/router';
import { CONSOLE_SIGN_IN_ATTEMPT } from './console-sign-in';

@Injectable({
    providedIn: 'root'
})
export class RoutingService {
    constructor(private authService: AuthService, private injector: Injector, private router: Router) {
    }

    routeAfterLogin$() {
        // Every completed sign-in lands here; a later, unrelated one must not inherit its source.
        this.authService.clearLoginSource();
        // Before the saved path, not as a route guard: guards run concurrently and one would spend it.
        return this.authService.registrationCompleted$().pipe(
            catchError(() => of(null)),
            switchMap(registered => {
                // The server answered, so the user is signed in: a later visit to the sign-in page
                // may start a console sign-in again. Not before: a sign-in whose session did not
                // stick also lands here, and clearing then would start the console sign-in in a loop.
                if (registered !== null) {
                    this.injector.get(CONSOLE_SIGN_IN_ATTEMPT).clear();
                }
                return registered === false
                    ? of(this.router.createUrlTree(['my-profile']))
                    : this.landing$();
            }),
        );
    }

    private landing$() {
        const requestPath = this.authService.takeSavedRequestPath();
        if (requestPath) {
            console.log("redirecting to saved path " + requestPath);
            return of(this.router.parseUrl(requestPath))
        }

        // Keep this import dynamic: a static one pulls the AWS SDK into the initial bundle.
        // Resolved through the root injector, so the service must stay providedIn:'root'.
        return from(import('../sv/storage-manager/service/dynamic-s3-connection.service')).pipe(
            // Shared included, for the reason welcomeGuard gives: an accepted invitation is
            // storage this person can open.
            switchMap(m => this.injector.get(m.DynamicS3ConnectionService).getConnections(true).pipe(
                // This PC does not count: it is no storage the user set up.
                map(connections => m.userConnections(connections)))),
            map(connections => {
                const afterLoginPath = connections.length ? 's3-explorer' : 's3-connections'
                return this.router.createUrlTree([afterLoginPath])
            }),
            // A failed chunk fetch or connections call would otherwise strand the
            // signed-in user on the login form with no error.
            catchError(() => of(this.router.createUrlTree(['s3-connections']))),
        )
    }

    routeTo(target: string) {
        return this.router.navigate([target]);
    }
}
