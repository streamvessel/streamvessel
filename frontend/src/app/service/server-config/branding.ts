import { ServerConfigState } from './server-config';
import { primaryTheme } from './brand-colour';

/**
 * A storage provider's branding, as a dedicated install answers it (`branding` in
 * `GET /be/api/install/config`), with every value checked: a value that is not what it should be
 * is dropped, and the app keeps its own in its place.
 */
export interface Branding {
    /** The provider's product name, shown in place of Stream Vessel's. */
    name: string | null;
    /** An absolute http(s) URL of the provider's logo. */
    logoUrl: string | null;
    /**
     * CSS hex colours (`#1a73e8`). The primary is kept only where a step of its scale is readable
     * in both schemes (`primaryTheme`); the accent draws no text, so any hex colour will do.
     */
    primary: string | null;
    accent: string | null;
    /** An absolute http(s) URL the "Back to console" link goes to. */
    consoleUrl: string | null;
}

/** Long enough for a product name, short enough not to break the topbar. */
const MAX_NAME_LENGTH = 60;

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * The branding to show: only a dedicated install's, and only from an answer the app has. A shared
 * install, an older server and a packaged app signed out show Stream Vessel's own.
 */
export function brandingOf(state: ServerConfigState): Branding | null {
    if (state.kind !== 'config' || !state.config.dedicated || !state.config.branding) {
        return null;
    }
    const raw = state.config.branding;
    const branding: Branding = {
        name: nameOf(raw.name),
        logoUrl: webUrl(raw.logoUrl),
        primary: readable(hexColor(raw.colors?.primary)),
        accent: hexColor(raw.colors?.accent),
        consoleUrl: webUrl(raw.consoleUrl),
    };
    return Object.values(branding).some(value => value !== null) ? branding : null;
}

function nameOf(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const name = value.trim();
    return name && name.length <= MAX_NAME_LENGTH ? name : null;
}

/**
 * An absolute http(s) URL, never `javascript:` or a relative path: it lands in an `href` and a
 * `src`. One that carries a username or password is refused too, so no credential reaches a page.
 */
export function webUrl(value: unknown): string | null {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const url = new URL(value.trim());
        if (url.username || url.password) return null;
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
        return null;
    }
}

function hexColor(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const color = value.trim();
    return HEX_COLOR.test(color) ? color : null;
}

/** The primary colour, when the app can paint it readably; see `primaryTheme`. */
function readable(color: string | null): string | null {
    return color && primaryTheme(color) ? color : null;
}

/** The hex primary the server sent, readable or not: for saying why one was not used. */
export function sentPrimary(state: ServerConfigState): string | null {
    return state.kind === 'config' && state.config.dedicated ? hexColor(state.config.branding?.colors?.primary) : null;
}
