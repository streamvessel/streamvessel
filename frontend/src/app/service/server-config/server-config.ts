import { webUrl } from './branding';

/**
 * What a server serves, as `GET /be/api/install/config` answers it. Anonymous, and the
 * same for every user of one server. Unknown keys are ignored and a missing key reads as off, so an
 * older or newer server is read the same way.
 */
export type SignInMode = 'stream-vessel-login' | 'console-session' | 'none';

export interface ServerBranding {
    name?: string;
    logoUrl?: string;
    colors?: { primary?: string; accent?: string };
    consoleUrl?: string;
}

export interface ServerSignIn {
    mode: SignInMode;
    google: boolean;
    github: boolean;
    email: boolean;
    /**
     * In `console-session` mode, the console watcher's URL: a hidden page on the
     * console's origin that tells the app who is signed in to the console. Null otherwise.
     */
    consoleWatcher: string | null;
}

export interface ServerConfig {
    dedicated: boolean;
    branding: ServerBranding | null;
    /** Null when the answer carries none: the app keeps its own rule rather than offer no way in. */
    signIn: ServerSignIn | null;
    /** Each value is a boolean, or an object of booleans (`zoom: { personal, company }`). */
    features: Record<string, unknown>;
}

/** A provider's dedicated install; false with no answer from the server. */
export function isDedicatedInstall(state: ServerConfigState): boolean {
    return state.kind === 'config' && state.config.dedicated;
}

const SIGN_IN_MODES: readonly SignInMode[] = ['stream-vessel-login', 'console-session', 'none'];

function isObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The answer as a config, or null when it is not one: a server without the route, or a proxy, can
 * answer 200 with an HTML page.
 */
export function parseServerConfig(raw: unknown): ServerConfig | null {
    if (!isObject(raw) || !isObject(raw['features'])) {
        return null;
    }
    return {
        dedicated: raw['dedicated'] === true,
        branding: isObject(raw['branding']) ? raw['branding'] as ServerBranding : null,
        signIn: isObject(raw['signIn']) ? parseSignIn(raw['signIn']) : null,
        features: { ...raw['features'] },
    };
}

function parseSignIn(signIn: Record<string, unknown>): ServerSignIn {
    const mode = SIGN_IN_MODES.includes(signIn['mode'] as SignInMode)
        ? signIn['mode'] as SignInMode : 'stream-vessel-login';
    return {
        mode,
        google: signIn['google'] === true,
        github: signIn['github'] === true,
        email: signIn['email'] === true,
        consoleWatcher: webUrl(signIn['consoleWatcher']),
    };
}

/** Whether the server serves a feature: true, or an object with any kind true (Zoom's personal or company). */
export function serverServes(config: ServerConfig, key: string): boolean {
    const value = config.features[key];
    if (value === true) {
        return true;
    }
    return isObject(value) && Object.values(value).some(kind => kind === true);
}

/**
 * Where the app stands with its server:
 * - `config`: the server's answer, fresh or the last good one kept for it;
 * - `older`: the server has no such route (401 signed out, 404 signed in): build flags alone;
 * - `not-read`: nothing was asked (a packaged app signed out, a unit test): build flags alone;
 * - `unreachable`: asked, no answer, and nothing kept. The web app shows "Can't reach" instead.
 */
export type ServerConfigState =
    /** `fresh`: from this session's ask; false while it is the answer kept from an earlier one. */
    | { kind: 'config'; config: ServerConfig; fresh: boolean }
    | { kind: 'older' }
    | { kind: 'not-read' }
    | { kind: 'unreachable' };
