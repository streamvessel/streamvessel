/**
 * Tier 1 of provider detection: URL shape alone, synchronous, safe on every keystroke.
 * Tiers 2 and 3 are cross-origin and live in WebDavProbeService, behind a user gesture.
 *
 * Every answer here is a DEFAULT the user may override, never an access decision.
 */
export type WebDavProviderId = 'nextcloud' | 'owncloud' | 'synology' | 'fastmail' | 'generic';

export interface AppPasswordHint {
    /** Where to go, as prose. Deep-link paths are version-dependent and not asserted. */
    steps: string;
}

export interface WebDavProviderTemplate {
    id: WebDavProviderId;
    label: string;
    /** URL shape shown as the placeholder; never prefilled. */
    urlExample?: string;
    secretLabel: string;
    /**
     * True where the stored secret is the user's ACCOUNT password rather than a revocable
     * scoped one. The dialog warns, because chrome.storage.local is unencrypted and an
     * account password has a far wider blast radius than an app password.
     */
    secretIsAccountPassword: boolean;
    appPasswordHint?: AppPasswordHint;
    /** Whether the connect dialog offers Login Flow v2 in place of the password field. */
    supportsLoginFlow: boolean;
}

const TEMPLATE_MAP: Record<WebDavProviderId, WebDavProviderTemplate> = {
    nextcloud: {
        id: 'nextcloud', label: 'Nextcloud', secretLabel: 'App password',
        urlExample: 'https://cloud.example.com/remote.php/dav/files/<user>/',
        secretIsAccountPassword: false, supportsLoginFlow: true,
        appPasswordHint: { steps: 'Open Settings, then Security, and create a new app password.' },
    },
    owncloud: {
        id: 'owncloud', label: 'ownCloud', secretLabel: 'App password',
        urlExample: 'https://cloud.example.com/remote.php/dav/files/<user>/',
        // False: Login Flow v2 is Nextcloud's (16+). ownCloud Server answers it with a 404.
        secretIsAccountPassword: false, supportsLoginFlow: false,
        appPasswordHint: { steps: 'Open Settings, then Security, and create a new app password.' },
    },
    synology: {
        id: 'synology', label: 'Synology', secretLabel: 'Password',
        urlExample: 'https://nas.example.com:5006/',
        secretIsAccountPassword: true, supportsLoginFlow: false,
        appPasswordHint: {
            steps: 'DSM has no app passwords — use your DSM account. '
                + 'If two-factor authentication is on, WebDAV may not accept it.',
        },
    },
    fastmail: {
        id: 'fastmail', label: 'Fastmail', secretLabel: 'App password',
        urlExample: 'https://myfiles.fastmail.com/',
        secretIsAccountPassword: false, supportsLoginFlow: false,
        appPasswordHint: { steps: 'Open Settings, then Privacy & Security, then App passwords.' },
    },
    generic: {
        id: 'generic', label: 'Other WebDAV server', secretLabel: 'Password',
        secretIsAccountPassword: true, supportsLoginFlow: false,
    },
};

/** Hand-ordered: this is the order the override dropdown shows, generic last. */
export const WEBDAV_PROVIDER_TEMPLATES: readonly WebDavProviderTemplate[] = [
    TEMPLATE_MAP.nextcloud, TEMPLATE_MAP.owncloud, TEMPLATE_MAP.synology,
    TEMPLATE_MAP.fastmail, TEMPLATE_MAP.generic,
];

/** `id` if this app has a template for it, which a value from a URL may not. */
export function knownWebDavProvider(id: string | null | undefined): WebDavProviderId | undefined {
    return WEBDAV_PROVIDER_TEMPLATES.find(t => t.id === id)?.id;
}

export function getWebDavProviderTemplate(id: WebDavProviderId): WebDavProviderTemplate {
    return TEMPLATE_MAP[id] ?? TEMPLATE_MAP.generic;
}

const SYNOLOGY_PORTS = new Set(['5005', '5006']);
const SYNOLOGY_HOSTS = /(^|\.)(synology\.me|quickconnect\.to)$/i;
const FASTMAIL_HOSTS = /(^|\.)fastmail\.com$/i;

/**
 * Nextcloud and ownCloud both serve /remote.php/dav and are indistinguishable by path.
 * This answers 'nextcloud' because it is far the more common; WebDavProbeService corrects
 * it from status.php's productname on Test.
 */
export function inferWebDavProvider(url: string): WebDavProviderId {
    const parsed = parse(url);
    if (!parsed) return 'generic';
    if (/\/remote\.php\/(dav|webdav)\b/i.test(parsed.pathname)) return 'nextcloud';
    if (SYNOLOGY_PORTS.has(parsed.port) || SYNOLOGY_HOSTS.test(parsed.hostname)) return 'synology';
    if (FASTMAIL_HOSTS.test(parsed.hostname)) return 'fastmail';
    return 'generic';
}

/**
 * The server root a status.php probe and an app-password link hang off. A subdirectory
 * install keeps its subdirectory, which is why this cuts at /remote.php rather than
 * returning the origin outright.
 */
export function serverRootOf(url: string): string {
    const parsed = parse(url);
    if (!parsed) return '';
    const cut = parsed.pathname.search(/\/remote\.php\b/i);
    return parsed.origin + (cut > 0 ? parsed.pathname.slice(0, cut) : '');
}

/**
 * Same server, by origin, and only between http(s) URLs. Anything that will not parse is a
 * different server, which is the safe direction. The scheme is checked because `.origin`
 * alone would let `blob:https://host/x` through as `https://host`.
 */
export function sameOrigin(a: string, b: string): boolean {
    const left = parse(a);
    const right = parse(b);
    return !!left && !!right && left.origin === right.origin;
}

function parse(url: string): URL | null {
    try {
        const parsed = new URL((url ?? '').trim());
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null;
    } catch {
        return null;
    }
}
