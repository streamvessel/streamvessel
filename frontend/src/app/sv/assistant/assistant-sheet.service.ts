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
 * generation, raised by every close and return, so an entry left from an earlier opening reads as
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

    private generation = 0;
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
            this.generation = Number(state[SHEET_GENERATION]) || 0;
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
            this.location.back();
            return;
        }
        this.generation++;
        if (this.narrow()) this.push('chat');
    }

    private onPop(state: unknown): void {
        const left = this.current;
        const marker = this.markerOf(state);
        this.current = marker;
        if (marker) {
            this.show(marker);
        } else if (left === 'chat' && this.mode() === 'open') {
            this.setClosed();
        }
    }

    private setClosed(): void {
        const was = this.mode();
        this.mode.set('closed');
        // Every close retires the markers left in the history, so Back onto one never reopens the sheet.
        this.generation++;
        if (was === 'open' && this.narrow()) this.closedNarrow();
    }

    private show(marker: Marker): void {
        this.opened.set(true);
        this.mode.set(marker === 'peek' && this.narrow() ? 'peek' : 'open');
    }

    private push(marker: Marker): void {
        const state = { ...(this.location.getState() as object ?? {}), [SHEET_MARKER]: marker, [SHEET_GENERATION]: this.generation };
        this.location.go(this.location.path(), '', state);
        this.current = marker;
    }

    private liveMarker(): Marker | null {
        return this.markerOf(this.location.getState());
    }

    /** A marker of this generation; an older one is an entry from an opening the user closed. */
    private markerOf(state: unknown): Marker | null {
        const marker = markerIn(state);
        return marker && Number((state as Record<string, unknown>)[SHEET_GENERATION]) === this.generation ? marker : null;
    }
}

function markerIn(state: unknown): Marker | null {
    const value = state && typeof state === 'object' ? (state as Record<string, unknown>)[SHEET_MARKER] : null;
    return value === 'chat' || value === 'peek' ? value : null;
}
