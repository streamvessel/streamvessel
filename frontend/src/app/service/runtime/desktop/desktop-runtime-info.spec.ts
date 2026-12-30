import { TestBed } from '@angular/core/testing';
import { DesktopRuntimeInfo } from './desktop-runtime-info';
import { ElectronAPI } from './electron-api';

describe('DesktopRuntimeInfo', () => {
    let api: ElectronAPI;
    let applyCount: number;

    beforeEach(() => {
        applyCount = 0;
        api = {
            storage: {} as any,
            runtime: { version: '0.1.2', storageEncrypted: true },
            updater: {
                onStatus: () => () => undefined,
                apply: async () => { applyCount++; },
                getStatus: async () => null,
                check: async () => ({ state: 'unsupported' as const }),
            },
            probe: { get: async () => ({ status: 0, failure: 'blocked' }), cancel: () => undefined },
            menu: { set: () => undefined, onCommand: () => () => undefined, native: () => undefined, state: () => undefined },
            downloads: { save: async () => undefined },
            signIn: { listen: async () => '', open: async () => null, cancel: () => undefined },
            defaultApp: { open: () => Promise.resolve(), cancel: () => undefined, onProgress: () => () => undefined },
        };
        (window as any).electronAPI = api;
        TestBed.configureTestingModule({ providers: [DesktopRuntimeInfo] });
    });

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    it('returns the version exposed by the preload', () => {
        expect(TestBed.inject(DesktopRuntimeInfo).getVersion()).toBe('0.1.2');
    });

    it('reports unavailable credential encryption only when the preload says the store is plain', () => {
        const info = TestBed.inject(DesktopRuntimeInfo);
        expect(info.credentialEncryptionUnavailable()).toBe(false);
        api.runtime.storageEncrypted = false;
        expect(info.credentialEncryptionUnavailable()).toBe(true);
    });

    it('delegates applyUpdate to electronAPI.updater.apply', () => {
        TestBed.inject(DesktopRuntimeInfo).applyUpdate();
        return Promise.resolve().then(() => expect(applyCount).toBe(1));
    });
});
