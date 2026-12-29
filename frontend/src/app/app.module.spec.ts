import { of } from 'rxjs';
import { APP_BOOTSTRAP_LISTENER, APP_INITIALIZER, FactoryProvider } from '@angular/core';
import { startAppMenu } from './service/app-menu-start';
import { environment } from '../environments/environment';
import { AppModule, forwardPendingExtensionInstalled, forwardPendingExtensionUpdated, hydrateClientToken } from './app.module';
import { CloudModule } from './cloud/cloud.module';
import { EDITION_MODULES } from './editions';
import { backendBase, backendOriginPattern } from './service/backend-url';
import { SKIP_RETRY } from './interceptors/http-context-tokens';
import { spyObj } from '../testing/spy-obj';
import type { KeyValueStorage } from './service/runtime/key-value-storage';
import type { AnalyticsService } from './service/analytics.service';
import type { ServerAddressService } from './service/server-address.service';
import type { HostPermissions } from './service/runtime/host-permissions';
import type { FeaturesService } from './service/features.service';
import type { HttpClient } from '@angular/common/http';
import type { AuthTokenService } from './service/auth-token.service';

describe('hydrateClientToken', () => {

    let originalTarget: string;

    let tokens: any;
    let http: any;
    let features: any;
    let permissions: any;
    let server: any;

    /** The reconcile is fired from a .then(), so let the microtask queue drain. */
    const flush = () => new Promise(resolve => setTimeout(resolve));

    beforeEach(() => {
        originalTarget = environment.target;

        tokens = spyObj<AuthTokenService>('AuthTokenService', ['hydrate']);
        tokens.hydrate.mockReturnValue(Promise.resolve());
        tokens.token = null;

        http = spyObj<HttpClient>('HttpClient', ['get']);
        http.get.mockReturnValue(of({}));

        features = spyObj<FeaturesService>('FeaturesService', ['isEnabled']);
        features.isEnabled.mockReturnValue(false);

        permissions = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        permissions.contains.mockReturnValue(Promise.resolve(true));
        permissions.request.mockReturnValue(Promise.resolve(true));

        server = spyObj<ServerAddressService>('ServerAddressService', ['hydrate']);
        server.hydrate.mockReturnValue(Promise.resolve());
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    // gate: [target, loginDisabled, expected hydrate() calls]
    ([
        ['web', false, 0],
        ['desktop', false, 1],
        ['desktop', true, 0],
        ['extension', true, 0],
        ['extension', false, 1],
    ] as const).forEach(([target, loginDisabled, calls]) => {
        it(`hydrates ${calls} time(s) when target=${target} DISABLE_LOGIN=${loginDisabled}`, async () => {
            environment.target = target;
            features.isEnabled.mockImplementation((name: string) => name === 'DISABLE_LOGIN' && loginDisabled);

            await hydrateClientToken(tokens, http, features, permissions, server)();

            expect(tokens.hydrate).toHaveBeenCalledTimes(calls);
        });
    });

    it('makes no request when nothing is stored', async () => {
        environment.target = 'extension';
        tokens.token = null;

        await hydrateClientToken(tokens, http, features, permissions, server)();
        await flush();

        expect(permissions.contains).not.toHaveBeenCalled();
        expect(http.get).not.toHaveBeenCalled();
    });

    it('makes no request when the grant is absent', async () => {
        environment.target = 'extension';
        tokens.token = 'stored-token';
        permissions.contains.mockReturnValue(Promise.resolve(false));

        await hydrateClientToken(tokens, http, features, permissions, server)();
        await flush();

        expect(permissions.contains).toHaveBeenCalledWith([backendOriginPattern()]);
        expect(http.get).not.toHaveBeenCalled();
    });

    it('reconciles once when a token is stored and granted', async () => {
        environment.target = 'extension';
        tokens.token = 'stored-token';

        await hydrateClientToken(tokens, http, features, permissions, server)();
        await flush();

        expect(http.get).toHaveBeenCalledTimes(1);
        expect(vi.mocked(http.get).mock.lastCall[0]).toBe(backendBase() + '/auth');
        // A reconcile retried six times over ~31s is not the single probe this intends.
        expect(vi.mocked(http.get).mock.lastCall[1].context.get(SKIP_RETRY)).toBe(true);
    });

    it('never prompts for the grant', async () => {
        environment.target = 'extension';
        tokens.token = 'stored-token';
        permissions.contains.mockReturnValue(Promise.resolve(false));

        await hydrateClientToken(tokens, http, features, permissions, server)();
        await flush();

        expect(permissions.request).not.toHaveBeenCalled();
    });
});

describe('forwardPendingExtensionUpdated', () => {

    let analytics: any;
    let storage: any;

    beforeEach(() => {
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackExtensionUpdated']);
        storage = spyObj<KeyValueStorage>('KeyValueStorage', ['get', 'remove']);
        storage.remove.mockReturnValue(Promise.resolve());
    });

    it('sends a pending update with both versions, then clears it', async () => {
        storage.get.mockReturnValue(Promise.resolve({ from: '1.7.0', to: '1.8.0' }));

        await forwardPendingExtensionUpdated(analytics, storage)();

        expect(storage.get).toHaveBeenCalledWith('extension_updated_pending');
        expect(storage.remove).toHaveBeenCalledWith('extension_updated_pending');
        expect(analytics.trackExtensionUpdated).toHaveBeenCalledTimes(1);
        expect(analytics.trackExtensionUpdated).toHaveBeenCalledWith('1.7.0', '1.8.0');
    });

    it('sends nothing and clears nothing when no update is pending', async () => {
        storage.get.mockReturnValue(Promise.resolve(null));

        await forwardPendingExtensionUpdated(analytics, storage)();

        expect(storage.remove).not.toHaveBeenCalled();
        expect(analytics.trackExtensionUpdated).not.toHaveBeenCalled();
    });

    [{ to: '1.8.0' }, { from: '1.7.0' }, { from: '', to: '1.8.0' }, { from: 1, to: '1.8.0' }].forEach(pending => {
        it(`clears a malformed flag without sending: ${JSON.stringify(pending)}`, async () => {
            storage.get.mockReturnValue(Promise.resolve(pending));

            await forwardPendingExtensionUpdated(analytics, storage)();

            expect(storage.remove).toHaveBeenCalledWith('extension_updated_pending');
            expect(analytics.trackExtensionUpdated).not.toHaveBeenCalled();
        });
    });

    it('swallows a storage failure', async () => {
        storage.get.mockReturnValue(Promise.reject(new Error('storage down')));

        await expect(forwardPendingExtensionUpdated(analytics, storage)()).resolves.not.toThrow();
        expect(analytics.trackExtensionUpdated).not.toHaveBeenCalled();
    });
});

describe('forwardPendingExtensionInstalled', () => {

    let analytics: any;
    let storage: any;

    beforeEach(() => {
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackExtensionInstalled']);
        storage = spyObj<KeyValueStorage>('KeyValueStorage', ['get', 'remove']);
        storage.remove.mockReturnValue(Promise.resolve());
    });

    it('sends a pending install with its version, then clears it', async () => {
        storage.get.mockReturnValue(Promise.resolve({ version: '1.8.0' }));

        await forwardPendingExtensionInstalled(analytics, storage)();

        expect(storage.get).toHaveBeenCalledWith('extension_installed_pending');
        expect(storage.remove).toHaveBeenCalledWith('extension_installed_pending');
        expect(analytics.trackExtensionInstalled).toHaveBeenCalledTimes(1);
        expect(analytics.trackExtensionInstalled).toHaveBeenCalledWith('1.8.0');
    });

    it('clears a flag with no version without sending', async () => {
        storage.get.mockReturnValue(Promise.resolve({ version: '' }));

        await forwardPendingExtensionInstalled(analytics, storage)();

        expect(storage.remove).toHaveBeenCalledWith('extension_installed_pending');
        expect(analytics.trackExtensionInstalled).not.toHaveBeenCalled();
    });
});

describe('AppModule', () => {
    // CloudModule is the one door into cloud/: whatever copy of the folder is built in
    // reaches the app through this import, or not at all.
    it('imports CloudModule', () => {
        const imports = (AppModule as {
            ɵinj?: {
                imports?: unknown[];
            };
        }).ɵinj?.imports ?? [];

        expect(imports.flat(Infinity)).toContain(CloudModule);
    });

    it('imports the editions this build contains', () => {
        const imports = ((AppModule as { ɵinj?: { imports?: unknown[] } }).ɵinj?.imports ?? []).flat(Infinity);

        expect(EDITION_MODULES.filter(edition => !imports.includes(edition))).toEqual([]);
    });

    // Angular calls a bootstrap listener once the root component is drawn, the toast host with it.
    // Started any earlier (an APP_INITIALIZER), the menu took picks the page could not yet answer:
    // MessageService dropped their toast, which on Windows was every early pick.
    it('starts the desktop menu once the root component is drawn, not before', () => {
        const providers = ((AppModule as {
            ɵinj?: {
                providers?: unknown[];
            };
        }).ɵinj?.providers ?? []).flat(Infinity) as FactoryProvider[];
        const started = (token: unknown) => providers.some(p => p?.provide === token && p.useFactory === startAppMenu);
        expect(started(APP_BOOTSTRAP_LISTENER)).toBe(true);
        expect(started(APP_INITIALIZER)).toBe(false);
    });
});
