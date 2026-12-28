import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class ShortcutListService {
    readonly visible = signal(false);

    open(): void {
        this.visible.set(true);
    }
}
