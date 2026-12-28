import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ExpandNameOnHoverDirective } from './expand-name-on-hover.directive';

@Component({
    template: `
        <div class="row" [style.opacity]="opacity" [style.background]="fill">
            <div [style.background]="tint" [style.margin-top.px]="top" style="width: 120px">
                <span class="cut" [appExpandNameOnHover]="name"
                      style="display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">
                    <i></i>{{ name }}
                </span>
            </div>
        </div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
    name = 'a-folder-name-far-too-long-for-the-column';
    opacity = '1';
    fill = 'rgb(255, 0, 0)';
    tint = 'transparent';
    top = 0;
}

describe('ExpandNameOnHoverDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    const copy = () => document.querySelector('.sv-expanded-name') as HTMLElement | null;
    const label = () => fixture.nativeElement.querySelector('.cut') as HTMLElement;

    beforeEach(() => {
        TestBed.configureTestingModule({ declarations: [HostComponent, ExpandNameOnHoverDirective] });
        fixture = TestBed.createComponent(HostComponent);
        // Pinned to the viewport: in the flow it would sit under Karma's HTML reporter, which
        // grows as the run goes on, and the copy is clamped to the viewport.
        Object.assign((fixture.nativeElement as HTMLElement).style, { position: 'fixed', top: '0', left: '40px' });
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
    });

    afterEach(() => {
        fixture.destroy();
        (fixture.nativeElement as HTMLElement).remove();
    });

    it('lays the whole name over the label, where it sits, for the eye only', () => {
        label().dispatchEvent(new MouseEvent('mouseenter'));

        const shown = copy()!;
        expect(shown.textContent).toBe('a-folder-name-far-too-long-for-the-column');
        expect(shown.getAttribute('aria-hidden')).toBe('true');
        const at = label().getBoundingClientRect();
        expect(parseFloat(shown.style.left)).toBeCloseTo(at.left, 0);
        expect(parseFloat(shown.style.top)).toBeCloseTo(at.top, 0);
    });

    // The bound name, not the label's text: a cell's markup brings whitespace and icons along,
    // and the spaces a key ends on are part of its name.
    it('shows the name it is given, trailing spaces and all', () => {
        fixture.componentInstance.name = 'a-key-far-too-long-for-the-column-ending-in-spaces  ';
        fixture.detectChanges();

        label().dispatchEvent(new MouseEvent('mouseenter'));

        expect(copy()!.textContent).toBe('a-key-far-too-long-for-the-column-ending-in-spaces  ');
    });

    it('is drawn on the row\'s own fill, under any tint between the row and the name', () => {
        fixture.componentInstance.tint = 'rgba(0, 0, 255, 0.5)';
        fixture.detectChanges();

        label().dispatchEvent(new MouseEvent('mouseenter'));

        const shown = getComputedStyle(copy()!);
        expect(shown.backgroundColor).toBe('rgb(255, 0, 0)');
        expect(shown.backgroundImage).toContain('rgba(0, 0, 255, 0.5)');
    });

    // color-mix() and the newer colour functions compute to the slash form, not rgba().
    it('reads a tint in the slash form as a tint, not as the row\'s fill', () => {
        fixture.componentInstance.tint = 'color(srgb 0 0 1 / 0.5)';
        fixture.detectChanges();

        label().dispatchEvent(new MouseEvent('mouseenter'));

        expect(getComputedStyle(copy()!).backgroundColor).toBe('rgb(255, 0, 0)');
    });

    it('stays as dim as the row it continues', () => {
        fixture.componentInstance.opacity = '0.5';
        fixture.detectChanges();

        label().dispatchEvent(new MouseEvent('mouseenter'));

        const shown = copy()!;
        expect(Number((shown.firstElementChild as HTMLElement).style.opacity)).toBeCloseTo(0.5, 2);
        // Only the text: the rows the copy covers must not show through it.
        expect(getComputedStyle(shown).opacity).toBe('1');
    });

    // Wrapped over the rows below, a long name on a low row would run off the screen.
    it('lifts a name that wraps past the bottom of the screen back onto it', () => {
        fixture.componentInstance.name = 'n'.repeat(1000);
        fixture.componentInstance.top = document.documentElement.clientHeight - 30;
        fixture.detectChanges();

        label().dispatchEvent(new MouseEvent('mouseenter'));

        const at = copy()!.getBoundingClientRect();
        expect(at.height).toBeGreaterThan(label().getBoundingClientRect().height);
        expect(at.top).toBeGreaterThanOrEqual(0);
        expect(at.bottom).toBeLessThanOrEqual(document.documentElement.clientHeight + 1);
    });

    // The row moved under the copy: drawn where the label was, it would float over another row.
    const moveRow = () => {
        fixture.componentInstance.top += 40;
        fixture.detectChanges();
    };

    // The hover's own scroll-into-view lands after mouseenter, and the other pane scrolls too.
    it('stays through a scroll that left the label where it was', () => {
        label().dispatchEvent(new MouseEvent('mouseenter'));
        label().dispatchEvent(new Event('scroll'));

        expect(copy()).not.toBeNull();
    });

    // A wheel scroll that stops under a still pointer brings no mouseenter.
    it('comes back on the next move after a scroll moved the row, but not mid-drag', () => {
        label().dispatchEvent(new MouseEvent('mouseenter'));
        moveRow();
        label().dispatchEvent(new Event('scroll'));
        expect(copy()).toBeNull();

        label().dispatchEvent(new MouseEvent('mousemove', { buttons: 1 }));
        expect(copy()).toBeNull();

        label().dispatchEvent(new MouseEvent('mousemove'));
        expect(copy()).not.toBeNull();
        expect(parseFloat(copy()!.style.top)).toBeCloseTo(label().getBoundingClientRect().top, 0);
    });

    it('takes the whole width of the screen for a name too tall to read beside its row', () => {
        fixture.componentInstance.name = 'n'.repeat(20000);
        fixture.detectChanges();

        label().dispatchEvent(new MouseEvent('mouseenter'));

        expect(copy()!.style.left).toBe('8px');
    });

    it('shows nothing for a name that fits', () => {
        fixture.componentInstance.name = 'short';
        fixture.detectChanges();

        label().dispatchEvent(new MouseEvent('mouseenter'));

        expect(copy()).toBeNull();
    });

    it('goes when the pointer leaves, the row is pressed, moved or given another name, or destroyed', () => {
        const enter = () => label().dispatchEvent(new MouseEvent('mouseenter'));

        enter();
        label().dispatchEvent(new MouseEvent('mouseleave'));
        expect(copy()).toBeNull();

        enter();
        label().dispatchEvent(new MouseEvent('mousedown'));
        expect(copy()).toBeNull();

        enter();
        moveRow();
        label().dispatchEvent(new Event('scroll'));
        expect(copy()).toBeNull();

        enter();
        fixture.componentInstance.name = 'another-name-the-scroller-put-in-this-row-far-too-long';
        fixture.detectChanges();
        expect(copy()).toBeNull();

        enter();
        fixture.destroy();
        expect(copy()).toBeNull();
    });
});
