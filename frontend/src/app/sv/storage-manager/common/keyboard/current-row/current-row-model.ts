export const TYPEAHEAD_RESET_MS = 1000;

/** A click range's rows had nothing ticked to give back. */
const NOTHING: readonly number[] = Object.freeze([]);

export interface TickPlan {
    tick: number[];
    untick: number[];
    restore: readonly number[];
}

/** Which row the keyboard is on, kept by id so a re-listing or a re-sort does not move it. */
export class CurrentRowModel {
    private ids: readonly string[] = [];
    private names: readonly string[] = [];
    private positions = new Map<string, number>();
    private currentId: string | null = null;
    /** The current item while the list is empty, as during a reload. */
    private heldId: string | null = null;
    private preferredId: string | null = null;
    /** Where a Shift+click range starts: the row the cursor last landed on outside a Shift run. */
    private anchorId: string | null = null;
    private lastIndex = -1;
    private typed = '';
    private typedAt = -Infinity;
    /** Rows this run ticked, each with the rows that were ticked just before it. */
    private run: { anchor: number; added: Map<number, readonly number[]> } | null = null;

    get current(): string | null {
        return this.currentId;
    }

    get currentIndex(): number {
        return this.currentId === null ? -1 : (this.positions.get(this.currentId) ?? -1);
    }

    get count(): number {
        return this.ids.length;
    }

    indexOf(id: string): number {
        return this.positions.get(id) ?? -1;
    }

    /** Returns true when the rows hold the preferred item, which is now current. */
    sync(ids: readonly string[], names: readonly string[]): boolean {
        this.ids = ids;
        this.names = names;
        this.positions = new Map(ids.map((id, i) => [id, i]));
        this.run = null;
        if (!ids.length) {
            this.heldId = this.currentId ?? this.heldId;
            this.currentId = null;
            return false;
        }
        const preferred = this.preferredId === null ? -1 : this.indexOf(this.preferredId);
        if (preferred >= 0) {
            this.heldId = null;
            this.select(preferred);
            return true;
        }
        const wanted = this.currentId ?? this.heldId;
        this.heldId = null;
        const kept = wanted === null ? -1 : this.indexOf(wanted);
        this.place(kept >= 0 ? kept : Math.min(Math.max(this.lastIndex, 0), ids.length - 1));
        return false;
    }

    /** Makes `id` current at the first sync that lists it, unless the user moves first. */
    prefer(id: string): void {
        this.preferredId = id;
    }

    endPreference(): void {
        this.preferredId = null;
    }

    /** A different folder's listing: the next rows start from their first. */
    reset(): void {
        this.currentId = null;
        this.heldId = null;
        this.preferredId = null;
        this.anchorId = null;
        this.lastIndex = -1;
        this.typed = '';
        this.run = null;
    }

    setCurrent(id: string): void {
        const index = this.indexOf(id);
        if (index >= 0) {
            this.select(index);
        }
    }

    moveTo(index: number): void {
        if (this.ids.length) {
            this.select(Math.max(0, Math.min(index, this.ids.length - 1)));
        }
    }

    moveBy(delta: number): void {
        this.moveTo(Math.max(this.currentIndex, 0) + delta);
    }

    /** Adds a typed character and moves to the next row whose name starts with the text so far. */
    type(char: string, now: number): boolean {
        if (now - this.typedAt > TYPEAHEAD_RESET_MS) {
            this.typed = '';
        }
        this.typedAt = now;
        this.typed += char.toLocaleLowerCase();
        const from = Math.max(this.currentIndex, 0);
        const first = this.typed.length === 1;
        if (this.jumpTo(this.typed, first ? from + 1 : from)) {
            return true;
        }
        const repeated = this.typed.length > 1 && [...this.typed].every(c => c === this.typed[0]);
        return repeated && this.jumpTo(this.typed[0], from + 1);
    }

    isTyping(now: number): boolean {
        return this.typed.length > 0 && now - this.typedAt <= TYPEAHEAD_RESET_MS;
    }

    endTyping(): void {
        this.typed = '';
    }

    /** Shift+arrow: moves by `delta` and says which rows to tick or untick. */
    extend(delta: number,
           ticked: (index: number) => boolean,
           tickable: (index: number) => boolean): TickPlan {
        const plan: TickPlan = { tick: [], untick: [], restore: [] };
        const from = this.currentIndex;
        if (from < 0) {
            return plan;
        }
        if (!this.run) {
            // A click anchor holds; one that is gone (a deleted row) gives way to where the run starts.
            if (this.anchorId === null || this.indexOf(this.anchorId) < 0) {
                this.anchorId = this.ids[from];
            }
            this.run = { anchor: from, added: new Map() };
            if (tickable(from) && !ticked(from)) {
                this.run.added.set(from, []);
                plan.tick.push(from);
            }
        }
        this.moveBy(delta);
        const to = this.currentIndex;
        if (to === from) {
            return plan;
        }
        const { anchor, added } = this.run;
        if (Math.abs(to - anchor) < Math.abs(from - anchor)) {
            const before = added.get(from);
            if (before) {
                added.delete(from);
                plan.untick.push(from);
                plan.restore = before;
            }
        } else if (tickable(to) && !ticked(to)) {
            added.set(to, this.ids.map((_, i) => i).filter(ticked));
            plan.tick.push(to);
        }
        return plan;
    }

    /**
     * Shift+click: makes `index` current and returns the rows from the anchor to it, in order.
     * The anchor stays, so the next Shift+click redraws the range from the same row, and
     * Shift+arrow while Shift is held grows or shrinks this range rather than starting its own.
     */
    rangeTo(index: number): number[] {
        if (index < 0 || index >= this.ids.length) {
            return [];
        }
        const anchorAt = this.anchorId === null ? -1 : this.indexOf(this.anchorId);
        const anchor = anchorAt >= 0 ? anchorAt : Math.max(this.currentIndex, 0);
        const step = index >= anchor ? 1 : -1;
        const range: number[] = [];
        for (let i = anchor; i !== index + step; i += step) {
            range.push(i);
        }
        // Started before the move, so the move leaves the anchor where it is.
        this.run = { anchor, added: new Map(range.map(i => [i, NOTHING])) };
        this.anchorId = this.ids[anchor];
        this.select(index);
        return range;
    }

    endRun(): void {
        this.run = null;
    }

    private jumpTo(prefix: string, start: number): boolean {
        const count = this.ids.length;
        for (let step = 0; step < count; step++) {
            const index = (start + step) % count;
            if (this.names[index].toLocaleLowerCase().startsWith(prefix)) {
                this.select(index);
                return true;
            }
        }
        return false;
    }

    private select(index: number): void {
        this.preferredId = null;
        this.place(index);
        if (!this.run) {
            this.anchorId = this.currentId;
        }
    }

    private place(index: number): void {
        this.currentId = this.ids[index];
        this.lastIndex = index;
    }
}
