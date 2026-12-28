import { FeaturesService } from '../features.service';
import { ServerConfig, ServerConfigState } from './server-config';
import { ServerConfigStateService } from './server-config-state.service';
import { ServerFeatures } from './server-features.service';

/** A `ServerFeatures` over these flags and this answer from the server (none by default: build flags alone). */
export function serverFeatures(features: FeaturesService, state: ServerConfigState = { kind: 'not-read' }): ServerFeatures {
    const store = new ServerConfigStateService();
    store.set(state);
    return new ServerFeatures(features, store);
}

/** A server's answer serving exactly the features named, with every sign-in method. */
export function configServing(features: Record<string, unknown>, signIn: Partial<NonNullable<ServerConfig['signIn']>> = {}): ServerConfigState {
    return {
        kind: 'config', fresh: true,
        config: {
            dedicated: false, branding: null,
            signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true, consoleWatcher: null, ...signIn },
            features,
        },
    };
}

/** A provider's dedicated install: no Stream Vessel sign-in, and its branding. */
export function dedicatedInstall(
    mode: 'console-session' | 'none' = 'console-session',
    branding: ServerConfig['branding'] = {
        name: 'Acme Cloud', logoUrl: 'https://acme.example/logo.svg',
        colors: { primary: '#1a73e8', accent: '#ff6600' }, consoleUrl: 'https://console.acme.example/',
    },
    consoleWatcher: string | null = mode === 'console-session' ? 'https://console.acme.example/stream-vessel/watcher.html' : null,
): ServerConfigState {
    return {
        kind: 'config', fresh: true,
        config: {
            dedicated: true, branding,
            signIn: { mode, google: false, github: false, email: false, consoleWatcher },
            features: { sharing: false, publicLinks: false, mcp: true },
        },
    };
}
