import { DefaultApp } from './default-app';
import { WebDefaultApp } from './web/web-default-app';
import { LocalDisk } from './local-disk';
import { WebLocalDisk } from './web/web-local-disk';
import { DownloadsFolder } from './downloads-folder';
import { WebDownloadsFolder } from './web/web-downloads-folder';
import { TestBed } from '@angular/core/testing';
import { AppMenu } from './app-menu';
import { CookieAccessor } from './cookie-accessor';
import { HostPermissions } from './host-permissions';
import { KeyValueStorage } from './key-value-storage';
import { RuntimeInfo } from './runtime-info';
import { RuntimeModule } from './runtime.module.web';
import { UpdateChannel } from './update-channel';
import { WebAuthFlow } from './web-auth-flow';
import { WebAppMenu } from './web/web-app-menu';
import { WebCookieAccessor } from './web/web-cookie-accessor';
import { WebHostPermissions } from './web/web-host-permissions';
import { WebKeyValueStorage } from './web/web-key-value-storage';
import { WebRuntimeInfo } from './web/web-runtime-info';
import { WebUpdateChannel } from './web/web-update-channel';
import { WebWebAuthFlow } from './web/web-web-auth-flow';

describe('RuntimeModule (web)', () => {
    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [RuntimeModule] });
    });

    it('binds KeyValueStorage to WebKeyValueStorage', () => {
        expect(TestBed.inject(KeyValueStorage)).toBeInstanceOf(WebKeyValueStorage);
    });

    it('binds RuntimeInfo to WebRuntimeInfo', () => {
        expect(TestBed.inject(RuntimeInfo)).toBeInstanceOf(WebRuntimeInfo);
    });

    it('binds UpdateChannel to WebUpdateChannel', () => {
        expect(TestBed.inject(UpdateChannel)).toBeInstanceOf(WebUpdateChannel);
    });

    it('binds WebAuthFlow to WebWebAuthFlow', () => {
        expect(TestBed.inject(WebAuthFlow)).toBeInstanceOf(WebWebAuthFlow);
    });

    it('binds CookieAccessor to WebCookieAccessor', () => {
        expect(TestBed.inject(CookieAccessor)).toBeInstanceOf(WebCookieAccessor);
    });

    it('binds DefaultApp to WebDefaultApp', () => {
        expect(TestBed.inject(DefaultApp)).toBeInstanceOf(WebDefaultApp);
    });

    it('binds LocalDisk to WebLocalDisk', () => {
        expect(TestBed.inject(LocalDisk)).toBeInstanceOf(WebLocalDisk);
    });

    it('binds DownloadsFolder to WebDownloadsFolder', () => {
        expect(TestBed.inject(DownloadsFolder)).toBeInstanceOf(WebDownloadsFolder);
    });

    it('binds HostPermissions to WebHostPermissions', () => {
        expect(TestBed.inject(HostPermissions)).toBeInstanceOf(WebHostPermissions);
    });

    it('binds AppMenu to WebAppMenu', () => {
        expect(TestBed.inject(AppMenu)).toBeInstanceOf(WebAppMenu);
    });
});
