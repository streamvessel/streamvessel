import { Injectable } from '@angular/core';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { ComparePair, CompareSide, compareSide, pairSelected, sameFile } from './compare-side';

/** What the toolbar's Compare offers for a selection: the pair it opens, or why it cannot. */
export type CompareOffer = { pair: ComparePair; label: string } | { reason: string };

/**
 * The file chosen with "Select for compare", remembered across panes, folders and connections
 * until another is chosen, as VS Code does. Every place that offers Compare asks it: the item menu
 * in both views, the toolbar and the viewer's header. Root, so a file chosen in one pane is there
 * in every other; it holds a row, not a listing, so it never goes stale in a way that matters: a
 * file deleted since reads as no longer there when the comparison opens.
 */
@Injectable({ providedIn: 'root' })
export class CompareSelection {
    private chosen: CompareSide | null = null;
    private readonly offers = new WeakMap<readonly ExplorerItem[], {
        scope: ConnectionScope | null | undefined; chosen: CompareSide | null; offer: CompareOffer;
    }>();

    /** The file chosen first, or null. */
    get first(): CompareSide | null {
        return this.chosen;
    }

    select(scope: ConnectionScope, item: ExplorerItem): void {
        if (item.isFolder) { return; }
        this.chosen = compareSide(scope, item);
    }

    /** Whether `item` is the file chosen first. */
    isFirst(scope: ConnectionScope, item: ExplorerItem): boolean {
        const first = this.first;
        return !!first && sameFile(first, compareSide(scope, item));
    }

    /** Whether "Compare with '…'" is offered on `item`: a file other than the one chosen first. */
    canCompareWith(scope: ConnectionScope, item: ExplorerItem): boolean {
        return !!this.first && !item.isFolder && !this.isFirst(scope, item);
    }

    /** "Compare with 'name'", naming the file chosen first. */
    compareWithLabel(): string {
        return `Compare with '${this.first?.item.name ?? ''}'`;
    }

    /** The first file chosen on the left and `item` on the right, as VS Code pairs them. */
    pairWith(scope: ConnectionScope, item: ExplorerItem): ComparePair | null {
        return this.canCompareWith(scope, item) ? { left: this.first, right: compareSide(scope, item) } : null;
    }

    /** Two files selected together, the older on the left (`pairSelected`). */
    pairOf(scope: ConnectionScope, items: readonly ExplorerItem[], opened?: ExplorerItem): ComparePair | null {
        if (items.length !== 2 || items.some(item => item.isFolder)) { return null; }
        const [a, b] = items.map(item => compareSide(scope, item));
        return pairSelected(a, b, opened ? compareSide(scope, opened) : undefined);
    }

    /**
     * The toolbar's Compare: two files selected, or one compared with the file chosen first. Each view's toolbar binds it on every change detection pass, and a
     * view's selection is a new array only when the selection changes, so the answer is kept per
     * selection until the scope or the file chosen first changes.
     */
    offer(scope: ConnectionScope | null | undefined, items: readonly ExplorerItem[]): CompareOffer {
        const kept = this.offers.get(items);
        if (kept && kept.scope === scope && kept.chosen === this.chosen) { return kept.offer; }
        const offer = this.offerFor(scope, items);
        this.offers.set(items, { scope, chosen: this.chosen, offer });
        return offer;
    }

    private offerFor(scope: ConnectionScope | null | undefined, items: readonly ExplorerItem[]): CompareOffer {
        if (scope && items.length === 2) {
            const pair = this.pairOf(scope, items);
            return pair ? { pair, label: 'Compare the two selected files' } : { reason: 'Only files can be compared.' };
        }
        if (scope && items.length === 1) {
            const pair = this.pairWith(scope, items[0]);
            if (pair) { return { pair, label: this.compareWithLabel() }; }
            if (items[0].isFolder) { return { reason: 'Only files can be compared.' }; }
        }
        return { reason: 'Select two files, or choose one with Select for compare first.' };
    }
}
