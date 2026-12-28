const FEATURE_PARAM = 'features';

export const FEATURE_OVERRIDE_STORAGE_KEY = 'sv.feature-overrides';

const FLAG_NAME = /^[A-Z][A-Z0-9_]*$/;

// DISABLE_* flags turn off a protection (login, CSRF), so a link must never be able to
// set one on. Off is safe: it restores the protected behavior and is how manual/e2e
// sessions opt into login on a build that hides it by default.
const PROTECTION_FLAG = /^DISABLE_/;

/**
 * What a build offers: `on` shows it, `coming-soon` shows a disabled entry with a Coming soon tag
 * where the surface has an entry to show, `off` shows nothing. docs/feature-flags.md.
 */
const FLAG_STATES = ['on', 'off', 'coming-soon'] as const;

export type FlagState = typeof FLAG_STATES[number];

function isFlagState(value: unknown): value is FlagState {
    return (FLAG_STATES as readonly unknown[]).includes(value);
}

const SOON_SUFFIX = ':SOON';

export type FeatureOverrides = Record<string, FlagState>;

/** An environment value as a state. A boolean (an environment not yet converted) reads as on or off. */
export function flagState(value: unknown): FlagState {
    return storedState(value) ?? 'off';
}

// Extension and desktop run HashLocationStrategy, so the query can sit after the '#'.
export function readFeatureParam(href: string): string | null {
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        return null;
    }
    const fromSearch = url.searchParams.get(FEATURE_PARAM);
    if (fromSearch !== null) {
        return fromSearch;
    }
    const query = url.hash.indexOf('?');
    if (query < 0) {
        return null;
    }
    return new URLSearchParams(url.hash.slice(query + 1)).get(FEATURE_PARAM);
}

/** `X` on, `-X` off, `X:soon` coming soon. */
export function parseFeatureOverrides(value: string): FeatureOverrides {
    const overrides: FeatureOverrides = {};
    for (const token of value.split(',')) {
        const trimmed = token.trim();
        if (!trimmed) {
            continue;
        }
        const negated = trimmed.startsWith('-');
        let name = (negated ? trimmed.slice(1).trim() : trimmed).toUpperCase();
        const soon = name.endsWith(SOON_SUFFIX);
        if (soon) {
            name = name.slice(0, -SOON_SUFFIX.length).trim();
        }
        const state: FlagState = negated ? 'off' : soon ? 'coming-soon' : 'on';
        if (overridable(name, state)) {
            overrides[name] = state;
        }
    }
    return overrides;
}

export function resolveFeatureOverrides(href: string, storage: Storage | null): FeatureOverrides {
    const param = readFeatureParam(href);
    if (param === null) {
        return readStored(storage);
    }
    const overrides = parseFeatureOverrides(param);
    try {
        if (Object.keys(overrides).length === 0) {
            storage?.removeItem(FEATURE_OVERRIDE_STORAGE_KEY);
        } else {
            storage?.setItem(FEATURE_OVERRIDE_STORAGE_KEY, JSON.stringify(overrides));
        }
    } catch {
        // A blocked sessionStorage degrades to url-only.
    }
    return overrides;
}

export function sessionOverrideStorage(): Storage | null {
    try {
        return window.sessionStorage ?? null;
    } catch {
        return null;
    }
}

function readStored(storage: Storage | null): FeatureOverrides {
    try {
        const raw = storage?.getItem(FEATURE_OVERRIDE_STORAGE_KEY);
        return raw ? sanitize(JSON.parse(raw)) : {};
    } catch {
        return {};
    }
}

/** Booleans (overrides stored before flags had three states, an environment not yet converted) read as on and off. */
function storedState(value: unknown): FlagState | null {
    if (value === true) return 'on';
    if (value === false) return 'off';
    return isFlagState(value) ? value : null;
}

function sanitize(value: unknown): FeatureOverrides {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const overrides: FeatureOverrides = {};
    for (const [name, stored] of Object.entries(value)) {
        const state = storedState(stored);
        if (state && overridable(name, state)) {
            overrides[name] = state;
        }
    }
    return overrides;
}

function overridable(name: string, state: FlagState): boolean {
    return FLAG_NAME.test(name) && (!PROTECTION_FLAG.test(name) || state === 'off');
}
