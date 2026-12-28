import { Injectable, NgZone } from '@angular/core';
import { Observable } from 'rxjs';
import { AppMenu, AppMenuEntry, AppMenuState, NativeEditRole } from '../app-menu';
import { inSubscribersZone } from '../../../utils/zone';

@Injectable()
export class DesktopAppMenu extends AppMenu {
    readonly available = !!window.electronAPI?.menu;

    constructor(private zone: NgZone) {
        super();
    }

    set(entries: readonly AppMenuEntry[]): void {
        window.electronAPI?.menu.set([...entries]);
    }

    commands(): Observable<string> {
        return new Observable<string>(subscriber => window.electronAPI?.menu.onCommand(id => subscriber.next(id)))
            .pipe(inSubscribersZone(this.zone));
    }

    native(role: NativeEditRole): void {
        window.electronAPI?.menu.native(role);
    }

    state(enabled: AppMenuState): void {
        window.electronAPI?.menu.state(enabled);
    }
}
