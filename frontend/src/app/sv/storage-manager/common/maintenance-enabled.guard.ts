import { inject } from '@angular/core';
import { CanMatchFn } from '@angular/router';
import { ServerFeatures } from '../../../service/server-config/server-features.service';
import { maintenanceAnywhere } from '../../../service/maintenance-enabled';

/** Read at match time, like sharingEnabledGuard: SV_ROUTES is a const with no injection
 *  context. Not matching falls through to the app-level `**`, which is /notfound. */
export const maintenanceEnabledGuard: CanMatchFn = () => maintenanceAnywhere(inject(ServerFeatures));
