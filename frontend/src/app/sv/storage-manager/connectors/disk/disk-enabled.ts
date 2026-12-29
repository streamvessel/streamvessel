import { FeaturesService } from '../../../../service/features.service';
import { desktopApp } from '../../../../service/target';
import { ConnectionTypeEnum, DiskConnection } from '../../service/dto/connection';
import { THIS_PC_ID, THIS_PC_NAME } from './disk-ids';
import { LocalDisk } from '../../../../service/runtime/local-disk';

/**
 * Whether the connection list shows This PC: the desktop app with `LOCAL_DISK` on, where main serves
 * the disk (`LocalDisk.available`: Windows, and the e2e suite's unpackaged app). The flag is no
 * permission: main's own switch decides what is served.
 */
export function diskEnabled(features: FeaturesService, disk: LocalDisk): boolean {
    return desktopApp() && disk.available && features.isEnabled('LOCAL_DISK');
}

/** The built-in connection, made afresh for each listing: it is never stored. */
export function thisPcConnection(): DiskConnection {
    return {
        connectionId: THIS_PC_ID,
        connectionName: THIS_PC_NAME,
        connector: 'disk',
        type: ConnectionTypeEnum.local,
        builtIn: true,
    };
}
