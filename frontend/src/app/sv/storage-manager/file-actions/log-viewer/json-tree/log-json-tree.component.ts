import { Component, EventEmitter, Input, OnChanges, Output, ChangeDetectionStrategy } from '@angular/core';
import { FilterOp } from '../log-sql';

/** A filter asked for from the tree: the key path below the row, and the value at its end. */
export interface TreePick {
    path: string[];
    value: string | null;
    op: FilterOp;
}

interface Entry {
    key: string;
    /** The key's path from the row, kept with it: a new array per redraw would rebuild the branch. */
    path: string[];
    value: unknown;
    branch: boolean;
}

/**
 * One level of a row shown as a tree, as the Workers Logs event view shows it: objects and arrays
 * fold, and each leaf offers to keep or hide the rows that hold its value. Recursive.
 */
@Component({
    selector: 'app-log-json-tree',
    templateUrl: './log-json-tree.component.html',
    styleUrls: ['./log-json-tree.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class LogJsonTreeComponent implements OnChanges {

    @Input() value: unknown;
    @Input() path: string[] = [];
    /** Levels at or above this open unfolded. */
    @Input() openDepth = 1;
    @Output() pick = new EventEmitter<TreePick>();

    /** Branches folded or unfolded by hand; the rest follow `openDepth`. */
    private readonly opened = new Map<string, boolean>();

    /** Kept, not derived per redraw: new objects would rebuild every branch, and fold it again. */
    entries: Entry[] = [];

    ngOnChanges(): void {
        const value = this.value;
        this.entries = value === null || typeof value !== 'object' ? []
            : Object.entries(value).map(([key, v]) => ({
                key, path: [...this.path, key], value: v, branch: v !== null && typeof v === 'object',
            }));
    }

    isOpen(entry: Entry): boolean {
        return this.opened.get(entry.key) ?? this.path.length + 1 < this.openDepth;
    }

    toggle(entry: Entry): void {
        this.opened.set(entry.key, !this.isOpen(entry));
    }

    byKey(_index: number, entry: Entry): string {
        return entry.key;
    }

    summary(value: unknown): string {
        return Array.isArray(value) ? `[${value.length}]` : `{${Object.keys(value as object).length}}`;
    }

    text(value: unknown): string {
        return value === null || value === undefined ? 'null' : typeof value === 'string' ? value : JSON.stringify(value);
    }

    kind(value: unknown): string {
        return value === null || value === undefined ? 'null' : typeof value;
    }

    emit(entry: Entry, op: FilterOp): void {
        const value = entry.value === null || entry.value === undefined ? null : this.text(entry.value);
        this.pick.emit({ path: entry.path, value, op });
    }

    copy(entry: Entry): void {
        void navigator.clipboard?.writeText(this.text(entry.value)).catch(() => undefined);
    }
}
