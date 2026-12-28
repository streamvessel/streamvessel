import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { inject } from '@angular/core';

// The shell reads the connection to open from ?open= and nowhere else. This rewrites
// the older /s3-explorer/:connectionId links into that form before the shell mounts.
export const openConnectionRedirectGuard: CanActivateFn = (route): UrlTree =>
    inject(Router).createUrlTree(['/s3-explorer'], {
        queryParams: { ...route.queryParams, open: route.paramMap.get('connectionId') },
    });
