import { ServerFeatures, Visibility } from './server-config/server-features.service';
import { packagedApp } from './target';

/**
 * Maintenance on one connection. A device connection's checks run in this app and need only the
 * build flag; an account connection's run on the server, which can switch them off.
 */
export function maintenanceFor(server: ServerFeatures, account: boolean): boolean {
    return account ? server.shown('maintenance') : server.buildState('MAINTENANCE') === 'on';
}

/**
 * The Maintenance page and its menu entry: shown wherever some connection this app can hold has it
 * (a packaged app's device connections need only the flag), else as the account side has it.
 */
export function maintenanceVisibility(server: ServerFeatures): Visibility {
    return maintenanceFor(server, true) || (packagedApp() && maintenanceFor(server, false))
        ? 'shown' : server.state('maintenance');
}

export function maintenanceAnywhere(server: ServerFeatures): boolean {
    return maintenanceVisibility(server) === 'shown';
}
