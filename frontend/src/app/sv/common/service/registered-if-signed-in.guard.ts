import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Observable, map, of, switchMap, take } from 'rxjs';
import { AuthService } from '../../../service/auth.service';
import { FeaturesService } from '../../../service/features.service';
import { loginAvailable } from '../../../service/login-availability';
import { AccountService } from './account.service';

/**
 * Not two canActivate entries: Angular runs those at once, so the registration call would
 * fire for a visitor with no account.
 */
export const registeredIfSignedInGuard: CanActivateFn = (route, state): Observable<boolean | UrlTree> => {
    const auth = inject(AuthService);
    const account = inject(AccountService);
    const features = inject(FeaturesService);
    const router = inject(Router);

    if (!loginAvailable(features)) {
        return of(router.createUrlTree(['/']));
    }

    return auth.signedIn$.pipe(
        take(1),
        switchMap(signedIn => signedIn
            ? account.getRegistrationCompleted().pipe(
                map(completed => completed ? true : router.createUrlTree(['my-profile'])))
            : of(true))
    );
};
