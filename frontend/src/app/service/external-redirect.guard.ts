import { inject, DOCUMENT } from '@angular/core';
import { CanActivateFn } from '@angular/router';

/**
 * Route guard factory that hard-redirects to an external URL and blocks
 * activation. Used for retired in-app site paths that moved to the
 * Astro site at streamvessel.com.
 */
export const externalRedirectGuard = (url: string): CanActivateFn => () => {
    inject(DOCUMENT).location.replace(url);
    return false;
};
