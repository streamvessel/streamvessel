import { Injectable, Optional } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';

/** Where Show hidden items is kept between runs. */
export const SHOW_HIDDEN_ITEMS_KEY = 'show_hidden_items';

/**
 * This PC's Show hidden items, as Explorer has it: off, a dot-name and what Windows marks hidden
 * or system are left out of the views (the disk process marks them, `DiskEntry.hidden`). Never
 * out of a walk: a copy or move of a folder takes them with it. Remembered in `KeyValueStorage`.
 */
@Injectable({ providedIn: 'root' })
export class HiddenItemsSetting {

    private value?: boolean;
    private read?: Promise<boolean>;
    private readonly changed = new Subject<boolean>();

    /** Each change, as it is made: every view of This PC lists again. */
    readonly changes$: Observable<boolean> = this.changed.asObservable();

    // Optional so a view's spec that provides no store builds: the setting then stays off.
    constructor(@Optional() private store?: KeyValueStorage) {
    }

    /** The setting now; false until it is read (`shown`). */
    get showing(): boolean {
        return !!this.value;
    }

    /** The setting, read from the store once. A store that cannot be read leaves them hidden. */
    shown(): Promise<boolean> {
        if (this.value !== undefined) { return Promise.resolve(this.value); }
        this.read ??= (this.store?.get<boolean>(SHOW_HIDDEN_ITEMS_KEY) ?? Promise.resolve(false))
            .then(value => this.value ??= value === true, () => this.value ??= false);
        return this.read;
    }

    async set(show: boolean): Promise<void> {
        if (this.value === show) { return; }
        this.value = show;
        this.changed.next(show);
        await this.store?.set(SHOW_HIDDEN_ITEMS_KEY, show).catch(() => undefined);
    }
}
