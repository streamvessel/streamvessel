import { FeaturesService } from './features.service';
import { usesClientToken } from './client-token';

/** Whether this target should expose login at all, independent of the methods it supports. */
export function loginAvailable(features: FeaturesService): boolean {
    return !features.isEnabled('DISABLE_LOGIN');
}

/**
 * Whether this client may offer someone an account at all. Both account prompts ask
 * it, so a target gaining or losing login moves them together rather than one at a time.
 */
export function accountOfferable(features: FeaturesService): boolean {
    return usesClientToken() && loginAvailable(features);
}
