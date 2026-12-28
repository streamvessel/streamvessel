import { Observable } from 'rxjs';
import type { AppMenuEntry, AppMenuState, NativeEditRole } from './desktop/electron-api';

export type { AppMenuEntry, AppMenuState, NativeEditRole };

export abstract class AppMenu {
    abstract readonly available: boolean;
    abstract set(entries: readonly AppMenuEntry[]): void;
    /** Emits in the zone it was subscribed from (`inSubscribersZone`), though each command comes over IPC. */
    abstract commands(): Observable<string>;
    abstract native(role: NativeEditRole): void;
    /** Greys out the entries that cannot run now, without rebuilding the menu. */
    abstract state(enabled: AppMenuState): void;
}
