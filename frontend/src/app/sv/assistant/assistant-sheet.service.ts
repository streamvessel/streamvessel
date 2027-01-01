import { Location } from '@angular/common';
import { Injectable, OnDestroy, signal } from '@angular/core';
import { SubscriptionLike } from 'rxjs';

/** Closed; open (a dock beside the panes, or a sheet over them on a phone); or hidden while a place it linked shows. */
export type SheetMode = 'closed' | 'open' | 'peek';
/** What a hidden chat is doing that the user should know of. */
export type AssistantActivity = 'answering' | 'waiting' | null;

type Marker = 'chat' | 'peek';
/** The keys of `history.state` that mark the sheet's own entries. No customer data goes in them. */
export const SHEET_MARKER = 'svAssistant';
export const SHEET_GENERATION = 'svAssistantGen';

/**
 * Whether the assistant shows, and on a phone the history entries that let Back close it. An entry
 * keeps the URL and the state it was pushed over, and adds a marker; the marker carries the sheet's
 * generation (a name for the page load and a count of closes), raised by every close and return, so an entry left from an earlier opening reads as
 * unmarked. Provided by the explorer shell: it lives and ends with the explorer.
 */
@Injectable()
export class AssistantSheet implements OnDestroy {
    readonly mode = signal<SheetMode>('closed');
    /** The panel has been mounted, and stays so the conversation is kept. */
    readonly opened = signal(false);
    readonly activity = signal<AssistantActivity>(null);
    readonly narrow = signal(false);
    /** Called when the sheet closes on a phone, by its arrow or by Back: the focus goes back to what opened it. */
    closedNarrow: () => void = () => undefined;

    /** A fresh name for each page load, so a reload never takes up an older load's entries again. */
    private readonly load = Math.random().toString(36).slice(2, 10);
    private closes = 0;
    private generation = `${this.load}.0`;
    /** Set while the return bar goes back onto the chat entry, whose marker a replace may have dropped. */
    private returning = false;
    /** The marker of the entry the page stands on, as last pushed or popped. */
    private current: Marker | null = null;
    private popped: SubscriptionLike | null = null;

    constructor(private location: Location) {
    }

    /** Starts following Back; a reload or Forward onto a current entry of ours opens the sheet. */
    attach(): void {
        const state = this.location.getState() as Record<string, unknown> | null;
        const marker = markerIn(state);
        if (marker) {
            this.generation = String(state[SHEET_GENERATION]);
            this.current = marker;
            this.show(marker);
        }
        this.popped = this.location.subscribe(event => this.onPop(event.state));
    }

    ngOnDestroy(): void {
        this.popped?.unsubscribe();
    }

    setNarrow(narrow: boolean): void {
        if (narrow === this.narrow()) return;
        this.narrow.set(narrow);
        if (narrow && this.mode() === 'open' && this.liveMarker() !== 'chat') this.push('chat');
        // The dock beside the panes shows both the chat and the place.
        if (!narrow && this.mode() === 'peek') this.mode.set('open');
    }

    toggle(): void {
        if (this.mode() === 'open') this.close();
        else this.open();
    }

    open(): void {
        if (this.mode() === 'peek') {
            this.returnToChat();
            return;
        }
        this.opened.set(true);
        this.mode.set('open');
        if (this.narrow() && this.liveMarker() !== 'chat') this.push('chat');
    }

    close(): void {
        const onChat = this.liveMarker() === 'chat';
        this.setClosed();
        // Off the entry this opening pushed, so the history does not grow with each opening.
        if (onChat) this.location.back();
    }

    /** A place the chat linked is opening in the explorer: on a phone the sheet steps aside for it. */
    peek(): void {
        if (!this.narrow() || this.mode() !== 'open') return;
        this.mode.set('peek');
        this.push('peek');
    }

    /** Back from a peek to the chat: onto the chat entry under it when nothing was pushed since, else a new one. */
    returnToChat(): void {
        this.mode.set('open');
        if (this.liveMarker() === 'peek') {
            this.current = 'chat';
            this.returning = true;
            this.location.back();
            return;
        }
        this.nextGeneration();
        if (this.narrow()) this.push('chat');
    }

    private onPop(state: unknown): void {
        const left = this.current;
        const marker = this.markerOf(state);
        const returning = this.returning;
        this.returning = false;
        if (returning && !marker) {
            // The explorer replaced the chat entry under the peek (a rename or delete of its folder) and
            // dropped the marker: it is still the chat's, so it is marked again rather than closed.
            this.replace('chat');
            return;
        }
        this.current = marker;
        if (marker) {
            this.show(marker);
        } else if (left === 'chat' && this.mode() === 'open' && this.narrow()) {
            // Only on a phone: beside the panes the explorer pushes folder entries of its own over the
            // chat's, and Back is theirs.
            this.setClosed();
        }
    }

    private setClosed(): void {
        const was = this.mode();
        this.mode.set('closed');
        // Every close retires the markers left in the history, so Back onto one never reopens the sheet.
        this.nextGeneration();
        if (was === 'open' && this.narrow()) this.closedNarrow();
    }

    private show(marker: Marker): void {
        this.opened.set(true);
        this.mode.set(marker === 'peek' && this.narrow() ? 'peek' : 'open');
    }

    private nextGeneration(): void {
        this.generation = `${this.load}.${++this.closes}`;
    }

    private push(marker: Marker): void {
        this.location.go(this.location.path(), '', this.marked(marker));
        this.current = marker;
    }

    private replace(marker: Marker): void {
        this.location.replaceState(this.location.path(), '', this.marked(marker));
        this.current = marker;
    }

    private marked(marker: Marker): object {
        return { ...(this.location.getState() as object ?? {}), [SHEET_MARKER]: marker, [SHEET_GENERATION]: this.generation };
    }

    private liveMarker(): Marker | null {
        return this.markerOf(this.location.getState());
    }

    /** A marker of this generation; an older one is an entry from an opening the user closed. */
    private markerOf(state: unknown): Marker | null {
        const marker = markerIn(state);
        return marker && String((state as Record<string, unknown>)[SHEET_GENERATION]) === this.generation ? marker : null;
    }
}

function markerIn(state: unknown): Marker | null {
    const value = state && typeof state === 'object' ? (state as Record<string, unknown>)[SHEET_MARKER] : null;
    return value === 'chat' || value === 'peek' ? value : null;
}
