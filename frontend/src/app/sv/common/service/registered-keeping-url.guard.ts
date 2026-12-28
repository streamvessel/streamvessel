import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Observable, map } from 'rxjs';
import { AuthService } from '../../../service/auth.service';
import { AccountService } from './account.service';

/**
 * For a link that must survive registration. Sign-in is already the parent route's: on web
 * `isLoggedInGuard` saves this URL and sends a signed-out user to log in. What is left is
 * registration, and unlike `isRegistrationCompletedGuard` this keeps the URL, so a first-time user
 * who accepts the terms comes back to the link rather than to the explorer: an MCP authorize
 * request still waiting (`mcp/connect`), or the bucket a provider's console opened (`open`).
 *
 * Both routes exist on the web build only; see sv-routing.module.ts.
 */
export const registeredKeepingUrlGuard: CanActivateFn = (route, state): Observable<boolean | UrlTree> => {
    const account = inject(AccountService);
    const auth = inject(AuthService);
    const router = inject(Router);
    return account.getRegistrationCompleted().pipe(map(completed => {
        if (completed) return true;
        auth.saveRequestPath(state.url);
        return router.createUrlTree(['my-profile']);
    }));
};
