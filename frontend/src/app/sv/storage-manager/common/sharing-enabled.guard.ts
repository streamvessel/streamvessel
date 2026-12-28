import { inject } from '@angular/core';
import { CanMatchFn } from '@angular/router';
import { ServerFeatures } from '../../../service/server-config/server-features.service';

/** SV_ROUTES is a top-level const with no injection context, so the build flag and the server's
 *  answer are read at match time. Coming soon has no page, so it matches nothing either. Not
 *  matching falls through to the app-level `**`, which is /notfound. */
export const sharingEnabledGuard: CanMatchFn = () => inject(ServerFeatures).shown('sharing');

/** The Public links page exists only where publishing does. */
export const publicLinksEnabledGuard: CanMatchFn = () => inject(ServerFeatures).shown('publicLinks');

/** The Automations pages exist only where automations are enabled. */
export const automationsEnabledGuard: CanMatchFn = () => inject(ServerFeatures).shown('automations');

/** The MCP page and an AI app's consent screen. */
export const mcpEnabledGuard: CanMatchFn = () => inject(ServerFeatures).shown('mcp');

export const logAgentsEnabledGuard: CanMatchFn = () => inject(ServerFeatures).shown('logIngest');

/** My profile, which a provider's install does not have. */
export const profilePageGuard: CanMatchFn = () => inject(ServerFeatures).profilePage();
