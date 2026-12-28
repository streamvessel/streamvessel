import { DefaultApp } from './default-app';
import { ExtensionDefaultApp } from './extension/extension-default-app';
import { LocalDisk } from './local-disk';
import { ExtensionLocalDisk } from './extension/extension-local-disk';
import { DownloadsFolder } from './downloads-folder';
import { ExtensionDownloadsFolder } from './extension/extension-downloads-folder';
import { TestBed } from '@angular/core/testing';
import { AppMenu } from './app-menu';
import { CookieAccessor } from './cookie-accessor';
import { ExtensionAppMenu } from './extension/extension-app-menu';
import { ExtensionCookieAccessor } from './extension/extension-cookie-accessor';
import { ExtensionHostPermissions } from './extension/extension-host-permissions';
import { ExtensionKeyValueStorage } from './extension/extension-key-value-storage';
import { ExtensionRuntimeInfo } from './extension/extension-runtime-info';
import { ExtensionUpdateChannel } from './extension/extension-update-channel';
import { ExtensionWebAuthFlow } from './extension/extension-web-auth-flow';
import { HostPermissions } from './host-permissions';
import { KeyValueStorage } from './key-value-storage';
import { RuntimeInfo } from './runtime-info';
import { RuntimeModule } from './runtime.module.extension';
import { UpdateChannel } from './update-channel';
import { WebAuthFlow } from './web-auth-flow';

describe('RuntimeModule (extension)', () => {
    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [RuntimeModule] });
    });

    it('binds KeyValueStorage to ExtensionKeyValueStorage', () => {
        expect(TestBed.inject(KeyValueStorage)).toBeInstanceOf(ExtensionKeyValueStorage);
    });

    it('binds RuntimeInfo to ExtensionRuntimeInfo', () => {
        expect(TestBed.inject(RuntimeInfo)).toBeInstanceOf(ExtensionRuntimeInfo);
    });

    it('binds UpdateChannel to ExtensionUpdateChannel', () => {
        expect(TestBed.inject(UpdateChannel)).toBeInstanceOf(ExtensionUpdateChannel);
    });

    it('binds WebAuthFlow to ExtensionWebAuthFlow', () => {
        expect(TestBed.inject(WebAuthFlow)).toBeInstanceOf(ExtensionWebAuthFlow);
    });

    it('binds CookieAccessor to ExtensionCookieAccessor', () => {
        expect(TestBed.inject(CookieAccessor)).toBeInstanceOf(ExtensionCookieAccessor);
    });

    it('binds DefaultApp to ExtensionDefaultApp', () => {
        expect(TestBed.inject(DefaultApp)).toBeInstanceOf(ExtensionDefaultApp);
    });

    it('binds LocalDisk to ExtensionLocalDisk', () => {
        expect(TestBed.inject(LocalDisk)).toBeInstanceOf(ExtensionLocalDisk);
    });

    it('binds DownloadsFolder to ExtensionDownloadsFolder', () => {
        expect(TestBed.inject(DownloadsFolder)).toBeInstanceOf(ExtensionDownloadsFolder);
    });

    it('binds HostPermissions to ExtensionHostPermissions', () => {
        expect(TestBed.inject(HostPermissions)).toBeInstanceOf(ExtensionHostPermissions);
    });

    it('binds AppMenu to ExtensionAppMenu', () => {
        expect(TestBed.inject(AppMenu)).toBeInstanceOf(ExtensionAppMenu);
    });
});
