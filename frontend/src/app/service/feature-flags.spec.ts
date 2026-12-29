import { environment as dev } from '../../environments/environment';
import { environment as prod } from '../../environments/environment.prod';
import { environment as extension } from '../../environments/environment.extension';
import { environment as extensionDev } from '../../environments/environment.extension-dev';
import { environment as extensionE2e } from '../../environments/environment.extension-e2e';
import { environment as electron } from '../../environments/environment.electron';
import { environment as electronDev } from '../../environments/environment.electron-dev';

type FlagValue = 'on' | 'off' | 'coming-soon';

// An environment missing any field listed below, or holding anything but a FlagValue, must stop compiling here.
type EnvWithFlags = {
    target: string;
    backEndUrl: string;
    backEndPort: string;
    mcpUrl: string;
    legal: {
        termsUrl: string;
        privacyUrl: string;
    };
    features: {
        GOOGLE_DRIVE: FlagValue;
        GITHUB: FlagValue;
        ZOOM: FlagValue;
        WEBEX: FlagValue;
        CONNECTION_ISSUE_REPORT: FlagValue;
        CONNECTION_SHARING: FlagValue;
        PUBLIC_LINKS: FlagValue;
        AUTOMATIONS: FlagValue;
        RECEIVE_SHARED_CONNECTIONS: FlagValue;
        DISABLE_LOGIN: FlagValue;
        WEBDAV: FlagValue;
        AZURE_BLOB: FlagValue;
        LOCAL_DISK: FlagValue;
        MCP: FlagValue;
        MAINTENANCE: FlagValue;
        LOG_AGENTS: FlagValue;
        ASSISTANT: FlagValue;
        PANE_FUNCTION_KEYS: FlagValue;
        SCOPED_CLOUD_CONNECTIONS_ENABLED: FlagValue;
    };
};

// Register every new src/environments/environment*.ts here, and the flag in docs/feature-flags.md.
const ENVIRONMENTS: ReadonlyArray<[
    file: string,
    env: EnvWithFlags
]> = [
    ['environment.ts', typed(dev)],
    ['environment.prod.ts', typed(prod)],
    ['environment.extension.ts', typed(extension)],
    ['environment.extension-dev.ts', typed(extensionDev)],
    ['environment.extension-e2e.ts', typed(extensionE2e)],
    ['environment.electron.ts', typed(electron)],
    ['environment.electron-dev.ts', typed(electronDev)],
];

const FLAG_VALUES: readonly string[] = ['on', 'off', 'coming-soon'];

/**
 * The environment literals' values widen to `string`, so the compiler checks only the keys here;
 * the spec below checks the values.
 */
function typed(env: {
    features: Record<keyof EnvWithFlags['features'], string>;
} & Omit<EnvWithFlags, 'features'>): EnvWithFlags {
    return env as EnvWithFlags;
}

describe('feature flags across environments', () => {

    // Pinned per file, not merely checked against the set: the desktop rules below
    // filter on `target`, so a wrong-but-valid value would make them match nothing and
    // pass without asserting anything.
    const EXPECTED_TARGET: Readonly<Record<string, string>> = {
        'environment.ts': 'web',
        'environment.prod.ts': 'web',
        'environment.extension.ts': 'extension',
        'environment.extension-dev.ts': 'extension',
        'environment.extension-e2e.ts': 'extension',
        'environment.electron.ts': 'desktop',
        'environment.electron-dev.ts': 'desktop',
    };
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} declares its target`, () => {
            expect(env.target).toBe(EXPECTED_TARGET[name]);
        });
    });

    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} gives every flag one of the three states`, () => {
            const odd = Object.entries(env.features).filter(([, value]) => !FLAG_VALUES.includes(value as string));
            expect(odd).toEqual([]);
        });
    });

    it('pins every registered environment', () => {
        expect(Object.keys(EXPECTED_TARGET).sort())
            .toEqual(ENVIRONMENTS.map(([name]) => name).sort());
    });

    // Drive is on for extension and web. Desktop has no WebAuthFlow, so the flag stays
    // off there; driveEnabled() excludes it by target too, and this keeps the two from
    // drifting apart.
    ENVIRONMENTS.filter(([, env]) => env.target === 'desktop').forEach(([name, env]) => {
        it(`${name} keeps GOOGLE_DRIVE off`, () => {
            expect(env.features.GOOGLE_DRIVE).toBe('off');
        });
    });

    // Reporting is on for the extension now that the backend endpoint is live.
    // It stays off where the feature is
    // not wired: web mode uses S3ConnectionComponent and the backend already logs the
    // test it ran itself, and desktop stays off until its file:// renderer has a
    // transport to the backend.
    it('environment.extension.ts enables CONNECTION_ISSUE_REPORT', () => {
        expect(extension.features.CONNECTION_ISSUE_REPORT).toBe('on');
    });

    // The e2e payload is patched into the extension build, not compiled against it, so a flag
    // left behind here runs the suite against a build nobody ships.
    it('environment.extension-e2e.ts carries the same flags as environment.extension.ts', () => {
        expect(extensionE2e.features).toEqual(extension.features);
    });

    const UNWIRED: ReadonlyArray<[
        string,
        EnvWithFlags
    ]> = [
        ['environment.prod.ts', typed(prod)],
        ['environment.electron.ts', typed(electron)],
    ];
    UNWIRED.forEach(([name, env]) => {
        it(`${name} keeps CONNECTION_ISSUE_REPORT off — the feature is not wired there`, () => {
            expect(env.features.CONNECTION_ISSUE_REPORT).toBe('off');
        });
    });

    // Sharing needs the backend account, which the web app and the signed-in extension reach and
    // the desktop app does not (no route from its file:// renderer). Derived from ENVIRONMENTS so
    // an eighth environment is covered without editing this.
    const ACCOUNT_TARGETS = ['web', 'extension'];
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} enables CONNECTION_SHARING only on web and the extension`, () => {
            expect(env.features.CONNECTION_SHARING).toBe(ACCOUNT_TARGETS.includes(env.target) ? 'on' : 'off');
        });
        it(`${name} enables PUBLIC_LINKS only on web and the extension`, () => {
            expect(env.features.PUBLIC_LINKS).toBe(ACCOUNT_TARGETS.includes(env.target) ? 'on' : 'off');
        });
    });

    // Receiving reaches further than granting — no target check — so an accidental flip here
    // ships someone else's connections to a target that cannot sign in to answer for them.
    // Turning one on stays a deliberate edit.
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} enables RECEIVE_SHARED_CONNECTIONS only on web and the extension`, () => {
            expect(env.features.RECEIVE_SHARED_CONNECTIONS).toBe(ACCOUNT_TARGETS.includes(env.target) ? 'on' : 'off');
        });
    });

    // Not released yet, so its Add connection tile says Coming soon. It comes on per target as the
    // connector lands.
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} keeps GITHUB coming soon`, () => {
            expect(env.features.GITHUB).toBe('coming-soon');
        });
    });

    // Not approved for release yet, so its tile says Coming soon; `?features=ZOOM` turns it on to test.
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} keeps ZOOM coming soon`, () => {
            expect(env.features.ZOOM).toBe('coming-soon');
        });
    });

    // Webex signs in through the backend, which the web app and the extension reach and the desktop
    // app does not; SERVER_FEATURES makes desktop coming soon by target too, and this keeps the two from
    // drifting apart. The connect dialog still asks the server whether it has the integration
    // configured (`/api/webex/availability`).
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} enables WEBEX only on web and the extension, coming soon elsewhere`, () => {
            expect(env.features.WEBEX).toBe(ACCOUNT_TARGETS.includes(env.target) ? 'on' : 'coming-soon');
        });
    });

    // The flag is the only switch. Web cannot reach a WebDAV server (no per-connection host
    // grant), so its environments keep it off. Desktop can: Electron does not apply CORS to
    // its file:// renderer, so the server needs no CORS headers (see e2e electron-webdav).
    const WEBDAV_ON = ['environment.extension.ts', 'environment.extension-dev.ts', 'environment.extension-e2e.ts',
        'environment.electron.ts', 'environment.electron-dev.ts'];
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} sets WEBDAV ${WEBDAV_ON.includes(name) ? 'on' : 'coming soon'}`, () => {
            expect(env.features.WEBDAV).toBe(WEBDAV_ON.includes(name) ? 'on' : 'coming-soon');
        });
    });

    // On in the development builds; coming soon in every build that ships, and in extension-e2e,
    // which must match extension.
    const AZURE_BLOB_ON = ['environment.ts', 'environment.extension-dev.ts',
        'environment.electron-dev.ts'];
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} sets AZURE_BLOB ${AZURE_BLOB_ON.includes(name) ? 'on' : 'coming soon'}`, () => {
            expect(env.features.AZURE_BLOB).toBe(AZURE_BLOB_ON.includes(name) ? 'on' : 'coming-soon');
        });
    });

    // On everywhere; desktop alone reads it, and only where main serves the disk (`diskEnabled`).
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} turns LOCAL_DISK on`, () => {
            expect(env.features.LOCAL_DISK).toBe('on');
        });
    });

    // On in every build (signed out, the page invites sign-in); the server's `mcp` switch hides it.
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} offers MCP`, () => {
            expect(env.features.MCP).toBe('on');
        });
    });

    // The web app and the extension both have an account to sign in to. The desktop app
    // still ships local-only: it has no WebAuthFlow and no route to the backend.
    ENVIRONMENTS.forEach(([name, env]) => {
        it(`${name} carries the target's DISABLE_LOGIN default`, () => {
            expect(env.features.DISABLE_LOGIN).toBe(name.startsWith('environment.electron') ? 'on' : 'off');
        });
    });
});

// Deliberately absent from the e2e payload: no OAuth client id belongs in a test
// artifact. `github` is not omitted — the suite drives the device flow against a stub,
// so its placeholder id must be present, and naming it here makes that a build
// obligation rather than a choice.
const E2E_OMITS = ['google'];

function omitted(keyPath: string): boolean {
    return E2E_OMITS.some(prefix => keyPath === prefix || keyPath.startsWith(`${prefix}.`));
}

function keyPaths(value: unknown, prefix = ''): string[] {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return [prefix];
    }
    const entries = Object.entries(value);
    // An empty object yields no child paths, so without this it is invisible here.
    if (entries.length === 0) {
        return [prefix];
    }
    return entries.flatMap(([key, child]) => keyPaths(child, prefix ? `${prefix}.${key}` : key));
}

// environment.extension-e2e.ts is patched into the built bundle rather than
// compiled against the app, so a field added to environment.extension.ts
// and forgotten here no longer breaks the build — it just reads `undefined` in
// every extension spec while production has a value. This is the only guard.
describe('environment.extension-e2e.ts', () => {
    it('carries every field of environment.extension.ts but the deliberate omissions', () => {
        // The patch splices in JSON.stringify(payload), which drops undefined-valued keys.
        const shipped = JSON.parse(JSON.stringify(extensionE2e));
        const expected = keyPaths(extension).filter(p => !omitted(p));
        expect(keyPaths(shipped).sort()).toEqual(expected.sort());
    });
});
