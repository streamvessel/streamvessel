import { Injectable, Optional, SkipSelf } from '@angular/core';
import { LoadProblem } from '../common/load-problem';

interface Offer {
    owner: unknown;
    open: () => void;
}

/** A connection whose bucket list failed, and the selector's way to list it again. */
export interface RootListingFailure {
    owner: unknown;
    problem: LoadProblem;
    retry: () => void;
    /** Opens a root the keys may use but could not list. */
    openByName?: (name: string) => void;
    /** The root last opened on this connection, to offer in the name box. */
    suggestedName?: string;
    /** Opens the connection's editor, where editing can fix the failure. */
    edit?: () => void;
}

/**
 * Connections a bucket selector has listed as having no buckets yet, with the selector's way to
 * create one. The explorer body below says so where it would show the files, and its button
 * opens the same dialog as the dropdown's footer; the selector's own row stays one line high.
 *
 * Scoped by element injector, so a body reaches the selector of its own pane: the two-pane view
 * holds its selector and list in one `FileExplorerComponent`, a narrow pane its header selector
 * and tree in one `ExplorerPaneComponent`. The wide tree-table's selector sits in the shell and
 * drives the focused pane, which a click in a pane makes it, so a pane's scope asks the shell's
 * when it holds no offer of its own.
 *
 * A bucket list that failed travels the same way, so the body says why nothing is open, with
 * Try again, instead of "No bucket is open." under a toast.
 */
@Injectable({ providedIn: 'root' })
export class NewBucketOffers {

    private readonly offers = new Map<string, Offer>();
    private readonly failures = new Map<string, RootListingFailure>();

    constructor(@Optional() @SkipSelf() private parent?: NewBucketOffers) {}

    /** `owner` is the selector; only it can withdraw the offer. */
    offer(connectionId: string, owner: unknown, open: () => void): void {
        this.offers.set(connectionId, { owner, open });
    }

    /** `owner` is the selector; withdraw() takes this back with its offers. */
    fail(connectionId: string, owner: unknown, problem: LoadProblem, retry: () => void,
         actions: Pick<RootListingFailure, 'openByName' | 'suggestedName' | 'edit'> = {}): void {
        this.failures.set(connectionId, { owner, problem, retry, ...actions });
    }

    withdraw(owner: unknown): void {
        for (const entries of [this.offers, this.failures] as Map<string, { owner: unknown }>[]) {
            for (const [connectionId, entry] of entries) {
                if (entry.owner === owner) {
                    entries.delete(connectionId);
                }
            }
        }
    }

    /** How to create a first bucket on `connectionId`, or undefined where none is on offer. */
    opener(connectionId: string | null | undefined): (() => void) | undefined {
        if (!connectionId) {
            return undefined;
        }
        return this.offers.get(connectionId)?.open ?? this.parent?.opener(connectionId);
    }

    /** Why `connectionId`'s bucket list failed, or undefined where it has not. */
    failure(connectionId: string | null | undefined): RootListingFailure | undefined {
        if (!connectionId) {
            return undefined;
        }
        return this.failures.get(connectionId) ?? this.parent?.failure(connectionId);
    }
}
