import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map, take } from 'rxjs/operators';
import { DynamicS3ConnectionService } from '../../storage-manager/service/dynamic-s3-connection.service';
import { OnboardingStateService } from '../../../service/onboarding-state.service';
import { welcomesOnInstall } from '../../../service/target';
import { userConnections } from '../../storage-manager/service/dto/connection';

/**
 * Someone with storage already goes to the connections, and from then on the page counts as
 * seen, so `firstRunGuard` stops sending them here.
 */
export const welcomeGuard: CanActivateFn = (): Observable<boolean | UrlTree> => {
    const router = inject(Router);
    const onboarding = inject(OnboardingStateService);
    // Shared included: someone who has accepted an invitation has storage they can use, so
    // greeting them with "set up your first connection" is wrong. A pending invitation is not
    // counted -- there is nothing to use yet, and the invitations block shows above this anyway.
    return inject(DynamicS3ConnectionService).listConnections(true).pipe(
        take(1),
        map(({ connections: listed, accountFailed }): boolean | UrlTree => {
            // This PC is always there and is no storage the user set up.
            const connections = userConnections(listed);
            if (connections.length > 0) {
                void onboarding.markWelcomeSeen();
            }
            // Only a signed-in client past the terms asks the account at all, so a failure to
            // read it rules out a first run whatever this device holds.
            return connections.length === 0 && !accountFailed || router.createUrlTree(['/s3-connections']);
        }),
        catchError(() => of<boolean | UrlTree>(true))
    );
};

/**
 * The app's home: the welcome page again until it counts as seen, in a build that opened it on
 * its own at install, where closing it is no answer (see `SEEN_AFTER_MS`). `welcomeGuard`
 * decides whether there is still nothing connected.
 */
export const firstRunGuard: CanActivateFn = async (): Promise<boolean | UrlTree> => {
    if (!welcomesOnInstall()) {
        return true;
    }
    const router = inject(Router);
    return await inject(OnboardingStateService).isWelcomeSeen() || router.createUrlTree(['/welcome']);
};
