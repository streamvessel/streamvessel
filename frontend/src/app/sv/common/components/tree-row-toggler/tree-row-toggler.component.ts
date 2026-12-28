import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { TreeTableToggler } from 'primeng/treetable';

/**
 * `p-treeTableToggler` with a name that follows the row. PrimeNG's own reads
 * `rowNode.expanded`, which is always undefined (the state is on `rowNode.node`), so
 * every toggler announced "Row Expanded", collapsed or not, and named no row.
 *
 * Extends the PrimeNG class so the toggle itself — the node's flag, the expand and
 * collapse events, the table's re-serialisation — stays theirs.
 */
@Component({
    selector: 'app-tree-row-toggler',
    template: `
        <button type="button" class="p-treetable-toggler" tabindex="-1" pRipple
                (click)="onClick($event)"
                [style.visibility]="isBranch ? 'visible' : 'hidden'"
                [style.margin-inline-start.px]="rowNode.level * 16"
                [attr.aria-label]="label"
                [attr.aria-expanded]="isBranch ? !!rowNode.node.expanded : null">
            <svg data-p-icon="chevron-down" *ngIf="rowNode.node.expanded" [attr.aria-hidden]="true"></svg>
            <svg data-p-icon="chevron-right" *ngIf="!rowNode.node.expanded" [attr.aria-hidden]="true"></svg>
        </button>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class TreeRowTogglerComponent extends TreeTableToggler {
    /** The row's name, as it reads in the Name cell. */
    @Input() name = '';

    /** PrimeNG's own test for a row that can open. */
    get isBranch(): boolean {
        const node = this.rowNode.node;
        return node.leaf === false || !!node.children?.length;
    }

    get label(): string {
        return `${this.rowNode.node.expanded ? 'Collapse' : 'Expand'} ${this.name}`;
    }
}
