import { environment } from '../../environments/environment';
import { FeaturesService } from './features.service';
import { desktopApp } from './target';

/**
 * Can this build reach Drive at all: the flag, a client id to authorize against, and a
 * target whose WebAuthFlow has a redirect address Google knows — which desktop's has not.
 */
export function driveEnabled(features: FeaturesService): boolean {
    return !desktopApp()
        && features.isEnabled('GOOGLE_DRIVE')
        && !!environment.google?.driveClientId;
}
