import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ResizeWithoutSortDirective } from './resize-without-sort.directive';

@Component({
    standalone: false,
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <table appResizeWithoutSort>
            <thead><tr><th (click)="sorted = sorted + 1">Name <span class="p-datatable-column-resizer"></span></th></tr></thead>
        </table>`,
})
class HostComponent {
    sorted = 0;
}

describe('ResizeWithoutSortDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let header: HTMLElement;
    let resizer: HTMLElement;

    function press(target: Element): void {
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    }

    /** A pointer's click, which counts its presses; `element.click()`, like Enter, counts none. */
    function release(target: Element): void {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    }

    beforeEach(() => {
        TestBed.configureTestingModule({ declarations: [HostComponent, ResizeWithoutSortDirective] });
        fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        header = fixture.nativeElement.querySelector('th');
        resizer = fixture.nativeElement.querySelector('.p-datatable-column-resizer');
    });

    it('keeps the click that ends a resize from the header', () => {
        press(resizer);
        release(header);
        expect(fixture.componentInstance.sorted).toBe(0);
    });

    it('lets a click on the header sort, also right after a resize', () => {
        press(resizer);
        release(header);
        press(header);
        release(header);
        expect(fixture.componentInstance.sorted).toBe(1);
    });

    it('forgets a resize released outside the table', () => {
        press(resizer);
        press(header);
        release(header);
        expect(fixture.componentInstance.sorted).toBe(1);
    });

    it('lets a click from the keyboard sort after a resize released outside the table', () => {
        press(resizer);
        header.click();
        expect(fixture.componentInstance.sorted).toBe(1);
    });
});
