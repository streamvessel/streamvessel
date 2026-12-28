import { environment } from '../../environments/environment';
import { FeaturesService } from './features.service';
import { RuntimeInfo } from './runtime/runtime-info';
import { configServing, serverFeatures } from './server-config/server-features.testing';
import { signInMethods, signInMode } from './sign-in-methods';

const flags = { isEnabled: () => false } as unknown as FeaturesService;
const runtime = { getClientId: () => 'store-extension-id' } as unknown as RuntimeInfo;

describe('signInMethods', () => {
    let savedTarget: string;

    beforeEach(() => { savedTarget = environment.target; });
    afterEach(() => (environment as any).target = savedTarget);

    it('offers what the server answers on the web app', () => {
        (environment as any).target = 'web';
        const server = serverFeatures(flags, configServing({}, { google: false, github: true, email: false }));
        expect(signInMethods(server, runtime)).toEqual({ google: false, github: true, email: false });
    });

    it("keeps today's rule when the server's answer carries no sign-in", () => {
        (environment as any).target = 'web';
        const answer = configServing({});
        if (answer.kind === 'config')
            answer.config.signIn = null;
        expect(signInMethods(serverFeatures(flags, answer), runtime)).toEqual({ google: true, github: true, email: true });
    });

    it("keeps today's rule on the web app facing an older server", () => {
        (environment as any).target = 'web';
        expect(signInMethods(serverFeatures(flags, { kind: 'older' }), runtime))
            .toEqual({ google: true, github: true, email: true });
    });

    it("keeps today's rule in a packaged app, which reads nothing before sign-in", () => {
        (environment as any).target = 'extension';
        const server = serverFeatures(flags, configServing({}, { google: false, github: false, email: false }));
        expect(signInMethods(server, runtime)).toEqual({ google: true, github: true, email: true });
    });

    it('names the mode the server signs in with, the login page by default', () => {
        (environment as any).target = 'web';
        expect(signInMode(serverFeatures(flags))).toBe('stream-vessel-login');
        expect(signInMode(serverFeatures(flags, configServing({}, { mode: 'console-session' })))).toBe('console-session');
    });
});
