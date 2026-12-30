import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { FeaturesService } from '../../../../service/features.service';
import { LocalDisk } from '../../../../service/runtime/local-disk';
import { diskEnabled } from '../../connectors/disk/disk-enabled';

/** This PC's starting view, only where This PC is served; elsewhere the app's home. */
export const thisPcHomeGuard: CanActivateFn = () =>
    diskEnabled(inject(FeaturesService), inject(LocalDisk)) || inject(Router).createUrlTree(['/']);
