import { NgModule } from '@angular/core';
import { AnonymousProbe } from './anonymous-probe';
import { AppMenu } from './app-menu';
import { CookieAccessor } from './cookie-accessor';
import { DefaultApp } from './default-app';
import { LocalDisk } from './local-disk';
import { DesktopLocalDisk } from './desktop/desktop-local-disk';
import { DesktopDefaultApp } from './desktop/desktop-default-app';
import { DownloadsFolder } from './downloads-folder';
import { DesktopDownloadsFolder } from './desktop/desktop-downloads-folder';
import { DesktopAnonymousProbe } from './desktop/desktop-anonymous-probe';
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
import { UpdateChannel } from './update-channel';
import { WebAuthFlow } from './web-auth-flow';

@NgModule({
    providers: [
        { provide: KeyValueStorage, useClass: DesktopKeyValueStorage },
        { provide: RuntimeInfo,     useClass: DesktopRuntimeInfo },
        { provide: UpdateChannel,   useClass: DesktopUpdateChannel },
        { provide: WebAuthFlow,     useClass: DesktopWebAuthFlow },
        { provide: CookieAccessor,  useClass: DesktopCookieAccessor },
        { provide: HostPermissions, useClass: DesktopHostPermissions },
        { provide: AnonymousProbe,  useClass: DesktopAnonymousProbe },
        { provide: AppMenu,         useClass: DesktopAppMenu },
        { provide: DownloadsFolder, useClass: DesktopDownloadsFolder },
        { provide: DefaultApp,      useClass: DesktopDefaultApp },
        { provide: LocalDisk,       useClass: DesktopLocalDisk },
    ]
})
export class RuntimeModule {}
