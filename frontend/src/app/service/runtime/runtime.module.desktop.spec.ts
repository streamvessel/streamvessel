import { DefaultApp } from './default-app';
import { DesktopDefaultApp } from './desktop/desktop-default-app';
import { LocalDisk } from './local-disk';
import { DesktopLocalDisk } from './desktop/desktop-local-disk';
import { DownloadsFolder } from './downloads-folder';
import { DesktopDownloadsFolder } from './desktop/desktop-downloads-folder';
import { TestBed } from '@angular/core/testing';
import { AppMenu } from './app-menu';
import { CookieAccessor } from './cookie-accessor';
import { DesktopAppMenu } from './desktop/desktop-app-menu';
import { DesktopCookieAccessor } from './desktop/desktop-cookie-accessor';
import { DesktopHostPermissions } from './desktop/desktop-host-permissions';
import { DesktopKeyValueStorage } from './desktop/desktop-key-value-storage';
import { DesktopRuntimeInfo } from './desktop/desktop-runtime-info';
import { DesktopUpdateChannel } from './desktop/desktop-update-channel';
import { DesktopWebAuthFlow } from './desktop/desktop-web-auth-flow';
import { HostPermissions } from './host-permissions';
import { KeyValueStorage } from './key-value-storage';
import { RuntimeInfo } from './runtime-info';
import { RuntimeModule } from './runtime.module.desktop';
import { UpdateChannel } from './update-channel';
import { WebAuthFlow } from './web-auth-flow';

describe('RuntimeModule (desktop)', () => {
    beforeEach(() => {
        // DesktopUpdateChannel subscribes to electronAPI.updater.onStatus in its
        // constructor; provide a minimal fake so DI construction succeeds.
        (window as any).electronAPI = {
            storage: {},
            runtime: { version: '0.0.0', storageEncrypted: true },
            updater: { onStatus: () => () => undefined, apply: async () => undefined, getStatus: async () => null, check: async () => ({ state: 'unsupported' as const }) },
        };
        TestBed.configureTestingModule({ imports: [RuntimeModule] });
    });

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    it('binds KeyValueStorage to DesktopKeyValueStorage', () => {
        expect(TestBed.inject(KeyValueStorage)).toBeInstanceOf(DesktopKeyValueStorage);
    });

    it('binds RuntimeInfo to DesktopRuntimeInfo', () => {
        expect(TestBed.inject(RuntimeInfo)).toBeInstanceOf(DesktopRuntimeInfo);
    });

    it('binds UpdateChannel to DesktopUpdateChannel', () => {
        expect(TestBed.inject(UpdateChannel)).toBeInstanceOf(DesktopUpdateChannel);
    });

    it('binds WebAuthFlow to DesktopWebAuthFlow', () => {
        expect(TestBed.inject(WebAuthFlow)).toBeInstanceOf(DesktopWebAuthFlow);
    });

    it('binds CookieAccessor to DesktopCookieAccessor', () => {
        expect(TestBed.inject(CookieAccessor)).toBeInstanceOf(DesktopCookieAccessor);
    });

    it('binds DefaultApp to DesktopDefaultApp', () => {
        expect(TestBed.inject(DefaultApp)).toBeInstanceOf(DesktopDefaultApp);
    });

    it('binds LocalDisk to DesktopLocalDisk', () => {
        expect(TestBed.inject(LocalDisk)).toBeInstanceOf(DesktopLocalDisk);
    });

    it('binds DownloadsFolder to DesktopDownloadsFolder', () => {
        expect(TestBed.inject(DownloadsFolder)).toBeInstanceOf(DesktopDownloadsFolder);
    });

    it('binds HostPermissions to DesktopHostPermissions', () => {
        expect(TestBed.inject(HostPermissions)).toBeInstanceOf(DesktopHostPermissions);
    });

    it('binds AppMenu to DesktopAppMenu', () => {
        expect(TestBed.inject(AppMenu)).toBeInstanceOf(DesktopAppMenu);
    });
});
