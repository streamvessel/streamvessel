import { Component, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TreeNode } from 'primeng/api';
import { ChevronDownIcon } from 'primeng/icons/chevrondown';
import { ChevronRightIcon } from 'primeng/icons/chevronright';
import { RippleModule } from 'primeng/ripple';
import { TreeTableModule } from 'primeng/treetable';
import { TreeRowTogglerComponent } from './tree-row-toggler.component';

@Component({
    template: `
        <p-treeTable [value]="nodes" (onNodeExpand)="expanded.push($event.node.data.name)">
            <ng-template pTemplate="body" let-rowNode let-rowData="rowData">
                <tr><td><app-tree-row-toggler [rowNode]="rowNode" [name]="rowData.name"></app-tree-row-toggler></td></tr>
            </ng-template>
        </p-treeTable>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
    expanded: string[] = [];
    nodes: TreeNode[] = [
        { data: { name: 'docs' }, leaf: false, children: [{ data: { name: 'a.txt' }, leaf: true }] },
        { data: { name: 'b.txt' }, leaf: true },
    ];
}

describe('TreeRowTogglerComponent', () => {
    function render() {
        TestBed.configureTestingModule({
            imports: [NoopAnimationsModule, TreeTableModule, RippleModule, ChevronDownIcon, ChevronRightIcon],
            declarations: [HostComponent, TreeRowTogglerComponent],
        });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const buttons = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.p-treetable-toggler'));
        return { fixture, buttons };
    }

    // PrimeNG's own toggler said "Row Expanded" on every row, open or not.
    it('names the row it opens and says whether it is open', () => {
        const { fixture, buttons } = render();
        const docs = buttons()[0];
        expect(docs.getAttribute('aria-label')).toBe('Expand docs');
        expect(docs.getAttribute('aria-expanded')).toBe('false');

        docs.click();
        fixture.detectChanges();

        expect(buttons()[0].getAttribute('aria-label')).toBe('Collapse docs');
        expect(buttons()[0].getAttribute('aria-expanded')).toBe('true');
        expect(buttons().length, 'the child row is drawn').toBe(3);
        expect(fixture.componentInstance.expanded).toEqual(['docs']);
    });

    it('stays out of sight, and claims no state, on a row that cannot open', () => {
        const { buttons } = render();
        const file = buttons()[1];
        expect(file.style.visibility).toBe('hidden');
        expect(file.hasAttribute('aria-expanded')).toBe(false);
    });
});
