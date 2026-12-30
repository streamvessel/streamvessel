import { environment } from '../../../environments/environment';
import { FeaturesService } from '../features.service';
import { FlagState } from '../feature-overrides';
import { visibility } from './server-features.service';
import { configServing, dedicatedInstall, serverFeatures } from './server-features.testing';
import { parseServerConfig, serverServes } from './server-config';

const build = (states: Record<string, FlagState>) => ({
    isEnabled: (flag: string) => states[flag] === 'on',
    state: (flag: string) => states[flag] ?? 'off',
}) as unknown as FeaturesService;

describe('visibility', () => {
    // The table in docs/feature-flags.md § The server decides, row by row.
    const CASES: ReadonlyArray<[
        FlagState,
        boolean | null,
        string
    ]> = [
        ['on', true, 'shown'], ['on', false, 'hidden'], ['on', null, 'shown'],
        ['coming-soon', true, 'coming-soon'], ['coming-soon', false, 'hidden'], ['coming-soon', null, 'coming-soon'],
        ['off', true, 'hidden'], ['off', false, 'hidden'], ['off', null, 'hidden'],
    ];
    CASES.forEach(([flag, served, expected]) => {
        it(`is ${expected} for a build flag ${flag} and a server answering ${served}`, () => {
            expect(visibility(flag, served)).toBe(expected);
        });
    });
});

describe('ServerFeatures', () => {

    it('goes by the build flag alone while the server has not answered', () => {
        const server = serverFeatures(build({ CONNECTION_SHARING: 'on', MCP: 'coming-soon' }));
        expect(server.state('sharing')).toBe('shown');
        expect(server.state('mcp')).toBe('coming-soon');
        expect(server.state('automations')).toBe('hidden');
    });

    it('goes by the build flag alone for an older server', () => {
        const server = serverFeatures(build({ PUBLIC_LINKS: 'on' }), { kind: 'older' });
        expect(server.shown('publicLinks')).toBe(true);
        expect(server.switchedOff('publicLinks')).toBe(false);
    });

    it('goes by the build flag alone when the server cannot be reached', () => {
        expect(serverFeatures(build({ MCP: 'on' }), { kind: 'unreachable' }).shown('mcp')).toBe(true);
    });

    it('hides what the server does not serve, however the build offers it', () => {
        const server = serverFeatures(build({ MCP: 'on', AUTOMATIONS: 'coming-soon' }), configServing({ mcp: false, automations: false }));
        expect(server.state('mcp')).toBe('hidden');
        expect(server.state('automations')).toBe('hidden');
        expect(server.switchedOff('mcp')).toBe(true);
    });

    it('never shows what the build leaves off, whatever the server serves', () => {
        expect(serverFeatures(build({}), configServing({ logIngest: true })).state('logIngest')).toBe('hidden');
    });

    it('reads granting and receiving from one server switch', () => {
        const server = serverFeatures(build({ CONNECTION_SHARING: 'on', RECEIVE_SHARED_CONNECTIONS: 'on' }), configServing({ sharing: false }));
        expect(server.shown('sharing')).toBe(false);
        expect(server.shown('receiveShares')).toBe(false);
    });

    it('serves Zoom when any kind of connection is served', () => {
        const flags = build({ ZOOM: 'on' });
        expect(serverFeatures(flags, configServing({ zoom: { personal: false, company: true } })).shown('zoom')).toBe(true);
        expect(serverFeatures(flags, configServing({ zoom: { personal: false, company: false } })).shown('zoom')).toBe(false);
    });

    it('offers a share\'s History only where the server\'s answer says its shares carry it', () => {
        expect(serverFeatures(build({})).servesShareHistory()).toBe(false);
        expect(serverFeatures(build({}), { kind: 'older' }).servesShareHistory()).toBe(false);
        expect(serverFeatures(build({}), configServing({ sharing: true })).servesShareHistory()).toBe(false);
        expect(serverFeatures(build({}), configServing({ sharing: true, shareHistory: true })).servesShareHistory()).toBe(true);
    });

    it('offers a key\'s History only where the server\'s answer says its keys take it', () => {
        expect(serverFeatures(build({})).servesKeyHistory()).toBe(false);
        expect(serverFeatures(build({}), { kind: 'older' }).servesKeyHistory()).toBe(false);
        expect(serverFeatures(build({}), configServing({ mcp: true })).servesKeyHistory()).toBe(false);
        expect(serverFeatures(build({}), configServing({ mcp: true, keyHistory: true })).servesKeyHistory()).toBe(true);
    });

    it('gives the sign-in methods only from an answer', () => {
        expect(serverFeatures(build({})).signIn()).toBeNull();
        expect(serverFeatures(build({}), configServing({}, { google: false })).signIn())
            .toEqual(expect.objectContaining({ google: false, github: true, email: true }));
    });

    it('has a profile page everywhere but a provider\'s install', () => {
        expect(serverFeatures(build({})).profilePage()).toBe(true);
        expect(serverFeatures(build({}), configServing({})).profilePage()).toBe(true);
        expect(serverFeatures(build({}), dedicatedInstall()).profilePage()).toBe(false);
    });

    it('reads a FeaturesService double that knows only isEnabled', () => {
        const server = serverFeatures({ isEnabled: (flag: string) => flag === 'MCP' } as unknown as FeaturesService);
        expect(server.state('mcp')).toBe('shown');
        expect(server.state('sharing')).toBe('hidden');
    });
});

describe('ServerFeatures target rules', () => {
    let savedTarget: string;

    beforeEach(() => { savedTarget = environment.target; });
    afterEach(() => Object.assign(environment, { target: savedTarget }));

    const allOn = build({
        CONNECTION_SHARING: 'on', RECEIVE_SHARED_CONNECTIONS: 'on', PUBLIC_LINKS: 'on', AUTOMATIONS: 'on',
        ZOOM: 'on', WEBEX: 'on', CONNECTION_ISSUE_REPORT: 'on', MCP: 'on', ASSISTANT: 'on',
    });
    const on = (target: string) => {
        Object.assign(environment, { target });
        return serverFeatures(allOn);
    };

    it('hides connection reports on desktop, whatever the flag says', () => {
        expect(on('desktop').state('connectionReports')).toBe('hidden');
    });

    it('offers sharing both ways and public links on every target', () => {
        for (const target of ['web', 'extension', 'desktop']) {
            const server = on(target);
            expect(server.shown('sharing'), target).toBe(true);
            expect(server.shown('receiveShares'), target).toBe(true);
            expect(server.shown('publicLinks'), target).toBe(true);
        }
    });

    it('offers automations on the web app alone', () => {
        expect(on('web').shown('automations')).toBe(true);
        expect(on('extension').state('automations')).toBe('hidden');
        expect(on('desktop').state('automations')).toBe('hidden');
    });

    it('offers the assistant on web and desktop, and only where the server serves it', () => {
        expect(on('web').shown('assistant')).toBe(true);
        expect(on('extension').state('assistant')).toBe('hidden');
        for (const target of ['web', 'desktop']) {
            Object.assign(environment, { target });
            expect(serverFeatures(allOn, configServing({ assistant: true })).state('assistant'), target).toBe('shown');
            expect(serverFeatures(allOn, configServing({ assistant: false })).state('assistant'), target).toBe('hidden');
            expect(serverFeatures(allOn, configServing({})).state('assistant'), target).toBe('hidden');
        }
        Object.assign(environment, { target: 'extension' });
        expect(serverFeatures(allOn, configServing({ assistant: true })).state('assistant')).toBe('hidden');
    });

    // Signed out there is no answer, and no account for the assistant to work on.
    it('offers the assistant on desktop only on the server\'s answer', () => {
        expect(on('desktop').state('assistant')).toBe('hidden');
    });

    it('shows Zoom and Webex as coming soon on desktop, and hides them there when the server does not serve them', () => {
        expect(on('web').state('zoom')).toBe('shown');
        expect(on('desktop').state('zoom')).toBe('coming-soon');
        expect(on('desktop').state('webex')).toBe('coming-soon');
        Object.assign(environment, { target: 'desktop' });
        expect(serverFeatures(allOn, configServing({ zoom: { personal: false, company: false } })).state('zoom')).toBe('hidden');
    });

    it('reads a build-only flag as a surface shows it, with no server say', () => {
        const server = serverFeatures(build({ WEBDAV: 'coming-soon', GITHUB: 'on' }), configServing({}));
        expect(server.buildVisibility('WEBDAV')).toBe('coming-soon');
        expect(server.buildVisibility('GITHUB')).toBe('shown');
        expect(server.buildVisibility('NOPE')).toBe('hidden');
    });
});

describe('parseServerConfig', () => {

    it('reads the answer the server sends', () => {
        const config = parseServerConfig({
            dedicated: false, branding: null,
            signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true },
            features: { sharing: true, zoom: { personal: true, company: false }, connectionReports: false },
        });
        expect(config?.signIn).toEqual({ mode: 'stream-vessel-login', google: true, github: true, email: true, consoleWatcher: null });
        expect(serverServes(config!, 'sharing')).toBe(true);
        expect(serverServes(config!, 'zoom')).toBe(true);
        expect(serverServes(config!, 'connectionReports')).toBe(false);
    });

    it('ignores unknown keys and reads missing ones as off', () => {
        const config = parseServerConfig({ features: { somethingNew: true }, extra: 1 });
        expect(config).not.toBeNull();
        expect(serverServes(config!, 'mcp')).toBe(false);
        expect(config!.signIn).toBeNull();
    });

    it('reads a sign-in object without its booleans as those methods off', () => {
        expect(parseServerConfig({ features: {}, signIn: { mode: 'stream-vessel-login' } })!.signIn)
            .toEqual({ mode: 'stream-vessel-login', google: false, github: false, email: false, consoleWatcher: null });
    });

    it('reads the console watcher only as an absolute http(s) URL', () => {
        const watcher = (value: unknown) =>
            parseServerConfig({ features: {}, signIn: { mode: 'console-session', consoleWatcher: value } })!.signIn!.consoleWatcher;
        expect(watcher('https://console.acme.example/stream-vessel/watcher.html'))
            .toBe('https://console.acme.example/stream-vessel/watcher.html');
        expect(watcher('/stream-vessel/watcher.html')).toBeNull();
        expect(watcher('javascript:alert(1)')).toBeNull();
        expect(watcher(42)).toBeNull();
    });

    it('takes the console-session and none modes, and nothing else', () => {
        expect(parseServerConfig({ features: {}, signIn: { mode: 'console-session' } })!.signIn.mode).toBe('console-session');
        expect(parseServerConfig({ features: {}, signIn: { mode: 'none' } })!.signIn.mode).toBe('none');
        expect(parseServerConfig({ features: {}, signIn: { mode: 'other' } })!.signIn.mode).toBe('stream-vessel-login');
    });

    it('is no config without a features object: an HTML page or an error body', () => {
        expect(parseServerConfig('<!doctype html>')).toBeNull();
        expect(parseServerConfig({ status: 404 })).toBeNull();
        expect(parseServerConfig(null)).toBeNull();
    });
});
