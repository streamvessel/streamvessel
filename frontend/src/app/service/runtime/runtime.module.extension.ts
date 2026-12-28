import { NgModule } from '@angular/core';
import { AnonymousProbe } from './anonymous-probe';
import { AppMenu } from './app-menu';
import { CookieAccessor } from './cookie-accessor';
import { DefaultApp } from './default-app';
import { LocalDisk } from './local-disk';
import { ExtensionLocalDisk } from './extension/extension-local-disk';
import { ExtensionDefaultApp } from './extension/extension-default-app';
import { DownloadsFolder } from './downloads-folder';
import { ExtensionDownloadsFolder } from './extension/extension-downloads-folder';
import { ExtensionAnonymousProbe } from './extension/extension-anonymous-probe';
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
import { UpdateChannel } from './update-channel';
import { WebAuthFlow } from './web-auth-flow';

@NgModule({
    providers: [
        { provide: KeyValueStorage, useClass: ExtensionKeyValueStorage },
        { provide: RuntimeInfo,     useClass: ExtensionRuntimeInfo },
        { provide: UpdateChannel,   useClass: ExtensionUpdateChannel },
        { provide: WebAuthFlow,     useClass: ExtensionWebAuthFlow },
        { provide: CookieAccessor,  useClass: ExtensionCookieAccessor },
        { provide: HostPermissions, useClass: ExtensionHostPermissions },
        { provide: AnonymousProbe,  useClass: ExtensionAnonymousProbe },
        { provide: AppMenu,         useClass: ExtensionAppMenu },
        { provide: DownloadsFolder, useClass: ExtensionDownloadsFolder },
        { provide: DefaultApp,      useClass: ExtensionDefaultApp },
        { provide: LocalDisk,       useClass: ExtensionLocalDisk },
    ]
})
export class RuntimeModule {}
