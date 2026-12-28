import { FeaturesService } from '../../../../service/features.service';
import { desktopApp } from '../../../../service/target';
import { ConnectionTypeEnum, DiskConnection } from '../../service/dto/connection';
import { THIS_PC_ID, THIS_PC_NAME } from './disk-ids';

/**
 * Whether the connection list shows This PC: the desktop app with `LOCAL_DISK` on. Not whether the
 * disk is served: main decides that alone, and with it off every call fails.
 */
export function diskEnabled(features: FeaturesService): boolean {
    return desktopApp() && features.isEnabled('LOCAL_DISK');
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
