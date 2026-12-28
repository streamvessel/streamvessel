import { environment } from '../../environments/environment';
import { FeaturesService } from './features.service';
import { ServerFeatures, Visibility } from './server-config/server-features.service';

/** The flag, and a client id to sign in against. */
export function githubEnabled(features: FeaturesService): boolean {
    return features.isEnabled('GITHUB')
        && !!environment.github?.clientId;
}

/** The Add connection tile: a build flag alone. On without a client id to sign in against is Coming soon. */
export function githubVisibility(server: ServerFeatures): Visibility {
    const state = server.buildVisibility('GITHUB');
    return state === 'shown' && !environment.github?.clientId ? 'coming-soon' : state;
}
