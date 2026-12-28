import { Component, NgZone, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ROW_ACTION_LONG_PRESS_MS, RowActionRevealDirective } from './row-action-reveal.directive';

@Component({
    template: `
        <div data-testid="row" [appRowActionReveal]="action">
            <span>File</span>
            <button #action type="button" data-testid="action">Actions</button>
        </div>
    `,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
}

describe('RowActionRevealDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let row: HTMLElement;
    let action: HTMLButtonElement;

    beforeEach(() => {
        TestBed.configureTestingModule({ declarations: [HostComponent, RowActionRevealDirective] });
        fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        row = fixture.nativeElement.querySelector('[data-testid="row"]');
        action = fixture.nativeElement.querySelector('[data-testid="action"]');
    });

    function pointer(type: string, init: PointerEventInit): void {
        row.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, ...init }));
    }

    it('reveals and focuses the action after a touch long press', fakeAsync(() => {
        pointer('pointerdown', { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
        tick(ROW_ACTION_LONG_PRESS_MS);

        expect(row.classList).toContain('row-action-revealed');
        expect(document.activeElement).toBe(action);
    }));

    it('does not treat a mouse press as a long press', fakeAsync(() => {
        pointer('pointerdown', { pointerType: 'mouse', button: 0 });
        tick(ROW_ACTION_LONG_PRESS_MS);

        expect(row.classList).not.toContain('row-action-revealed');
    }));

    it('cancels when the pointer moves far enough to be a scroll', fakeAsync(() => {
        pointer('pointerdown', { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
        pointer('pointermove', { pointerType: 'touch', clientX: 10, clientY: 30 });
        tick(ROW_ACTION_LONG_PRESS_MS);

        expect(row.classList).not.toContain('row-action-revealed');
    }));

    // Every pointer move over the tree's rows lands here; one that cannot change the screen
    // must not cost a change-detection pass.
    it('runs no change detection for a pointer move', fakeAsync(() => {
        pointer('pointerdown', { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
        let passes = 0;
        const counting = TestBed.inject(NgZone).onMicrotaskEmpty.subscribe(() => passes++);

        pointer('pointermove', { pointerType: 'mouse', clientX: 10, clientY: 10 });
        pointer('pointermove', { pointerType: 'touch', clientX: 12, clientY: 12 });
        pointer('pointermove', { pointerType: 'touch', clientX: 10, clientY: 30 });
        counting.unsubscribe();

        expect(passes).toBe(0);
    }));

    it('stops listening for moves once the press ends', () => {
        const directive = fixture.debugElement.query(By.directive(RowActionRevealDirective))
            .injector.get(RowActionRevealDirective);
        const moves = vi.spyOn(directive as any, 'onPointerMove').mockImplementation(() => undefined);
        pointer('pointerdown', { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
        pointer('pointermove', { pointerType: 'touch', clientX: 12, clientY: 12 });
        pointer('pointerup', { pointerType: 'touch' });

        pointer('pointermove', { pointerType: 'touch', clientX: 14, clientY: 14 });

        expect(moves).toHaveBeenCalledTimes(1);
    });

    function contextMenu(): MouseEvent {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        row.dispatchEvent(event);
        return event;
    }

    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

    it('opens the action menu on a mouse right-click, in place of the browser menu', async () => {
        const clicks = vi.spyOn(action, 'click').mockImplementation(() => undefined);
        pointer('pointerdown', { pointerType: 'mouse', button: 2 });

        expect(contextMenu().defaultPrevented).toBe(true);
        // A frame later: the press's own focus scroll would close a menu opened at once.
        expect(clicks).not.toHaveBeenCalled();
        await nextFrame();
        expect(clicks).toHaveBeenCalledTimes(1);
    });

    it('opens the action menu on a right-click no pointer announced', async () => {
        const clicks = vi.spyOn(action, 'click').mockImplementation(() => undefined);

        expect(contextMenu().defaultPrevented).toBe(true);
        await nextFrame();
        expect(clicks).toHaveBeenCalledTimes(1);
    });

    it('opens one menu for two right-clicks in the same frame', async () => {
        const clicks = vi.spyOn(action, 'click').mockImplementation(() => undefined);
        contextMenu();
        contextMenu();

        await nextFrame();
        expect(clicks).toHaveBeenCalledTimes(1);
    });

    // A 2-in-1: a finger tap, then a right-click with a pad that announces no pointer.
    it('lets a touch press speak only for its own contextmenu', async () => {
        const clicks = vi.spyOn(action, 'click').mockImplementation(() => undefined);
        pointer('pointerdown', { pointerType: 'touch', button: 0 });
        pointer('pointerup', { pointerType: 'touch' });
        contextMenu();

        contextMenu();

        await nextFrame();
        expect(clicks).toHaveBeenCalledTimes(1);
    });

    for (const pointerType of ['touch', 'pen']) {
        it(`only suppresses the contextmenu a ${pointerType} long press fires`, async () => {
            const clicks = vi.spyOn(action, 'click').mockImplementation(() => undefined);
            pointer('pointerdown', { pointerType, button: 0, clientX: 10, clientY: 10 });
            pointer('pointerup', { pointerType });

            expect(contextMenu().defaultPrevented).toBe(true);
            await nextFrame();
            expect(clicks).not.toHaveBeenCalled();
        });
    }

    it('suppresses the synthesized click after a touch long press to prevent unwanted navigation', fakeAsync(() => {
        pointer('pointerdown', { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
        tick(ROW_ACTION_LONG_PRESS_MS);

        // Row is now revealed; a touch long press generates a synthesized click
        // that bubbles up. The directive must stop it to prevent e.g. folder navigation.
        const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
        const stopped = vi.spyOn(clickEvent, 'stopPropagation').mockImplementation(() => undefined);
        row.dispatchEvent(clickEvent);

        expect(stopped).toHaveBeenCalled();
    }));

    it('only suppresses the synthesized click once, so a later tap still navigates', fakeAsync(() => {
        pointer('pointerdown', { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 });
        tick(ROW_ACTION_LONG_PRESS_MS);

        // First click is the synthesized one the long press generates; it must
        // be suppressed but must also consume the reveal so the next tap works.
        const firstClick = new MouseEvent('click', { bubbles: true, cancelable: true });
        const firstStopped = vi.spyOn(firstClick, 'stopPropagation').mockImplementation(() => undefined);
        row.dispatchEvent(firstClick);
        expect(firstStopped).toHaveBeenCalled();
        expect(row.classList).not.toContain('row-action-revealed');

        // A subsequent tap on the label is a real navigation gesture.
        const secondClick = new MouseEvent('click', { bubbles: true, cancelable: true });
        const secondStopped = vi.spyOn(secondClick, 'stopPropagation').mockImplementation(() => undefined);
        row.dispatchEvent(secondClick);

        expect(secondStopped).not.toHaveBeenCalled();
    }));
});
