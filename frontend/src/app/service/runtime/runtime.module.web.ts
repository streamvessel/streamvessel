import { NgModule } from '@angular/core';
import { AnonymousProbe } from './anonymous-probe';
import { AppMenu } from './app-menu';
import { CookieAccessor } from './cookie-accessor';
import { DefaultApp } from './default-app';
import { LocalDisk } from './local-disk';
import { WebLocalDisk } from './web/web-local-disk';
import { WebDefaultApp } from './web/web-default-app';
import { DownloadsFolder } from './downloads-folder';
import { WebDownloadsFolder } from './web/web-downloads-folder';
import { HostPermissions } from './host-permissions';
import { KeyValueStorage } from './key-value-storage';
import { RuntimeInfo } from './runtime-info';
import { UpdateChannel } from './update-channel';
import { WebAuthFlow } from './web-auth-flow';
import { WebAnonymousProbe } from './web/web-anonymous-probe';
import { WebAppMenu } from './web/web-app-menu';
import { WebCookieAccessor } from './web/web-cookie-accessor';
import { WebHostPermissions } from './web/web-host-permissions';
import { WebKeyValueStorage } from './web/web-key-value-storage';
import { WebRuntimeInfo } from './web/web-runtime-info';
import { WebUpdateChannel } from './web/web-update-channel';
import { WebWebAuthFlow } from './web/web-web-auth-flow';

@NgModule({
    providers: [
        { provide: KeyValueStorage, useClass: WebKeyValueStorage },
        { provide: RuntimeInfo,     useClass: WebRuntimeInfo },
        { provide: UpdateChannel,   useClass: WebUpdateChannel },
        { provide: WebAuthFlow,     useClass: WebWebAuthFlow },
        { provide: CookieAccessor,  useClass: WebCookieAccessor },
        { provide: HostPermissions, useClass: WebHostPermissions },
        { provide: AnonymousProbe,  useClass: WebAnonymousProbe },
        { provide: AppMenu,         useClass: WebAppMenu },
        { provide: DownloadsFolder, useClass: WebDownloadsFolder },
        { provide: DefaultApp,      useClass: WebDefaultApp },
        { provide: LocalDisk,       useClass: WebLocalDisk },
    ]
})
export class RuntimeModule {}
