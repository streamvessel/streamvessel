import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { FeaturesService } from './features.service';
import { loginAvailable } from './login-availability';

/** Keeps every login entry point unreachable when this target ships without login. */
export const loginEnabledGuard: CanActivateFn = () => {
    const features = inject(FeaturesService);
    return loginAvailable(features) || inject(Router).createUrlTree(['/']);
};
