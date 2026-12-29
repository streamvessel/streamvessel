import { Component, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Splitter, SplitterModule } from 'primeng/splitter';
import { SplitterLabelDirective } from './splitter-label.directive';

@Component({
    template: `
        <p-splitter [panelSizes]="[25, 75]" appSplitterLabel="Resize the folder tree">
            <ng-template pTemplate><div>tree</div></ng-template>
            <ng-template pTemplate><div>list</div></ng-template>
        </p-splitter>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
}

describe('SplitterLabelDirective', () => {
    // PrimeNG gives the role to the gutter and the value to the handle.
    it('puts the separator, its range and its name on the handle that takes focus', () => {
        TestBed.configureTestingModule({
            imports: [SplitterModule],
            declarations: [HostComponent, SplitterLabelDirective],
        });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const gutter = host.querySelector('.p-splitter-gutter')!;
        const handle = gutter.querySelector('.p-splitter-gutter-handle')!;

        expect(gutter.hasAttribute('role')).toBe(false);
        expect(handle.getAttribute('role')).toBe('separator');
        expect(handle.getAttribute('tabindex')).toBe('0');
        expect(handle.getAttribute('aria-label')).toBe('Resize the folder tree');
        expect(handle.getAttribute('aria-orientation')).toBe('vertical');
        expect(handle.getAttribute('aria-valuemin')).toBe('0');
        expect(handle.getAttribute('aria-valuemax')).toBe('100');
        expect(Number(handle.getAttribute('aria-valuenow'))).toBe(25);
    });

    // PrimeNG gives each panel tabindex="-1", so a click on its empty space focused all of it.
    it('keeps the panels from taking focus', () => {
        TestBed.configureTestingModule({
            imports: [SplitterModule],
            declarations: [HostComponent, SplitterLabelDirective],
        });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const panels = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.p-splitterpanel'));

        expect(panels.length).toBe(2);
        expect(panels.some(panel => panel.hasAttribute('tabindex'))).toBe(false);
    });

    // The first move shifts the gutter off the pressed point, and the browser then drags the row
    // now under it, which swallowed the release and left the gutter following the pointer.
    it('keeps a drag of the gutter from dragging a row, and only that', () => {
        TestBed.configureTestingModule({
            imports: [SplitterModule],
            declarations: [HostComponent, SplitterLabelDirective],
        });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const row = host.querySelector('.p-splitterpanel > div')!;
        const dragRow = () => {
            const event = new DragEvent('dragstart', { bubbles: true, cancelable: true });
            row.dispatchEvent(event);
            return event.defaultPrevented;
        };

        expect(dragRow(), 'a row drags while the gutter is at rest').toBe(false);
        host.querySelector('.p-splitter-gutter')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(dragRow()).toBe(true);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        expect(dragRow(), 'and again once it is released').toBe(false);
    });

    // FileExplorerComponent restores a collapsed folder pane by assigning panelSizes after
    // PrimeNG's own layout, which never updates PrimeNG's value.
    it('follows sizes assigned after the first layout', () => {
        TestBed.configureTestingModule({
            imports: [SplitterModule],
            declarations: [HostComponent, SplitterLabelDirective],
        });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const splitter = fixture.debugElement.query(By.directive(Splitter)).componentInstance as Splitter;

        splitter.panelSizes = [0, 100];
        fixture.detectChanges();

        const handle = (fixture.nativeElement as HTMLElement).querySelector('.p-splitter-gutter-handle')!;
        expect(handle.getAttribute('aria-valuenow')).toBe('0');
    });
});
