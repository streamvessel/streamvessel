import { environment } from '../../environments/environment';
import { COMMUNITY_EXTENSION_ID, providerSignInAvailable } from './provider-sign-in';
import { useChosenServer } from './backend-url';
import { RuntimeInfo } from './runtime/runtime-info';

describe('providerSignInAvailable', () => {

    let original: {
        target: string;
        backEndUrl: string;
    };

    const runtime = (id: string | undefined) => ({ getClientId: () => id }) as RuntimeInfo;

    beforeEach(() => {
        original = { target: environment.target, backEndUrl: environment.backEndUrl };
        environment.target = 'extension';
        environment.backEndUrl = 'https://app.example.com';
        useChosenServer('');
    });

    afterEach(() => {
        environment.target = original.target;
        environment.backEndUrl = original.backEndUrl;
        useChosenServer('');
    });

    it('is offered by the store extension on the build\'s server', () => {
        expect(providerSignInAvailable(runtime('storeid'))).toBe(true);
    });

    it('is not offered on another server, which does not allowlist this extension', () => {
        useChosenServer('https://sv.example.com');

        expect(providerSignInAvailable(runtime('storeid'))).toBe(false);
    });

    it('is never offered by the community extension', () => {
        expect(providerSignInAvailable(runtime(COMMUNITY_EXTENSION_ID))).toBe(false);
    });

    it('is offered on desktop on the build\'s server alone', () => {
        environment.target = 'desktop';

        expect(providerSignInAvailable(runtime(undefined))).toBe(true);

        useChosenServer('https://sv.example.com');
        expect(providerSignInAvailable(runtime(undefined))).toBe(false);
    });

    it('is offered on web', () => {
        environment.target = 'web';

        expect(providerSignInAvailable(runtime(undefined))).toBe(true);
    });
});
