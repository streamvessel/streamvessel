import { Component, CUSTOM_ELEMENTS_SCHEMA, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { KeepFocusDirective } from './keep-focus.directive';
import { sendFocusEventsWhileUnfocused } from './testing/focus-events';

@Component({
    template: `
        <div class="shell" appKeepFocus>
            <button class="toolbar">Delete</button>
            <app-explorer-pane class="first focused-pane">
                <div class="dead-space">status</div>
                <table data-keyboard-list tabindex="0"><tbody><tr><td>row</td></tr></tbody></table>
            </app-explorer-pane>
            <app-explorer-pane class="second">
                <button class="pane-button">Up</button>
                <table data-keyboard-list tabindex="0"><tbody><tr><td>row</td></tr></tbody></table>
            </app-explorer-pane>
        </div>
        <button class="outside">elsewhere</button>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
}

describe('KeepFocusDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let root: HTMLElement;
    let overlays: HTMLElement[];

    const settle = () => new Promise<void>(resolve => setTimeout(resolve));
    let pageFocused: boolean;

    async function disable(control: HTMLElement): Promise<void> {
        const lost = new Promise(resolve => control.addEventListener('focusout', resolve, { once: true }));
        control.setAttribute('disabled', '');
        if (!pageFocused) {
            for (let polls = 0; document.activeElement === control; polls++) {
                if (polls === 10) {
                    throw new Error('focus never left the disabled control');
                    return;
                }
                control.getBoundingClientRect();
                await settle();
            }
            control.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        }
        await lost;
    }

    const q = (selector: string) => root.querySelector<HTMLElement>(selector)!;

    function overlay(className: string, focusable = 'button'): {
        box: HTMLElement;
        inner: HTMLElement;
    } {
        const box = document.createElement('div');
        box.className = className;
        const inner = document.createElement(focusable);
        inner.tabIndex = 0;
        box.appendChild(inner);
        document.body.appendChild(box);
        overlays.push(box);
        inner.focus();
        return { box, inner };
    }

    const openDialog = () => overlay('p-dialog').box;

    beforeEach(() => {
        pageFocused = sendFocusEventsWhileUnfocused();
        overlays = [];
        TestBed.configureTestingModule({
            declarations: [HostComponent, KeepFocusDirective],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
        });
        fixture = TestBed.createComponent(HostComponent);
        root = fixture.nativeElement;
        document.body.appendChild(root);
        fixture.detectChanges();
    });

    afterEach(() => {
        overlays.forEach(o => o.remove());
        root.remove();
    });

    it('puts focus back where it was when a dialog closes', async () => {
        q('.toolbar').focus();
        openDialog().remove();
        await settle();
        expect(document.activeElement).toBe(q('.toolbar'));
    });

    it('falls back to the active list when that element is gone', async () => {
        q('.toolbar').focus();
        const dialog = openDialog();
        q('.toolbar').remove();
        dialog.remove();
        await settle();
        expect(document.activeElement).toBe(q('.first table'));
    });

    it('falls back to the active list when that element can no longer take focus', async () => {
        q('.toolbar').focus();
        const dialog = openDialog();
        q('.toolbar').setAttribute('disabled', '');
        dialog.remove();
        await settle();
        expect(document.activeElement).toBe(q('.first table'));
    });

    it('returns to the list a menu was opened from when picking an item closes it', async () => {
        q('.second table').focus();
        overlay('p-tieredmenu', 'ul').box.remove();
        await settle();
        expect(document.activeElement).toBe(q('.second table'));
    });

    it('returns to the toolbar when the upload panel closes', async () => {
        q('.toolbar').focus();
        overlay('p-popover').box.remove();
        await settle();
        expect(document.activeElement).toBe(q('.toolbar'));
    });

    it('returns to the pane a dialog was opened from', async () => {
        q('.second table').focus();
        openDialog().remove();
        await settle();
        expect(document.activeElement).toBe(q('.second table'));
    });

    it('falls back to the last pane focused when the focused-pane mark is absent', async () => {
        q('.first').classList.remove('focused-pane');
        q('.pane-button').focus();
        const dialog = openDialog();
        q('.pane-button').remove();
        dialog.remove();
        await settle();
        expect(document.activeElement).toBe(q('.second table'));
    });

    it('moves focus to the list when the focused control disappears', async () => {
        q('.toolbar').focus();
        q('.toolbar').remove();
        await settle();
        expect(document.activeElement).toBe(q('.first table'));
    });

    it('leaves focus alone while the overlay that held it is still open', async () => {
        q('.toolbar').focus();
        const { inner } = overlay('p-overlay');
        inner.remove();
        await settle();
        expect(document.activeElement).toBe(document.body);
    });

    it('restores focus once an overlay closes after its focused item went first', async () => {
        q('.toolbar').focus();
        const { box, inner } = overlay('p-overlay');
        inner.remove();
        await settle();
        box.remove();
        await settle();
        expect(document.activeElement).toBe(q('.toolbar'));
    });

    it('leaves focus alone while a modal dialog is still open', async () => {
        const mask = document.createElement('div');
        mask.className = 'p-dialog-mask p-overlay-mask';
        document.body.appendChild(mask);
        overlays.push(mask);
        q('.toolbar').focus();
        openDialog().remove();
        await settle();
        expect(document.activeElement).toBe(document.body);
    });

    it('restores focus once the last modal over the explorer closes', async () => {
        q('.toolbar').focus();
        const outer = overlay('p-dialog-mask p-overlay-mask').box;
        overlay('p-dialog-mask p-overlay-mask').box.remove();
        await settle();
        expect(document.activeElement).toBe(document.body);
        outer.remove();
        await settle();
        expect(document.activeElement).toBe(q('.toolbar'));
    });

    it('moves focus to the list when the control it went back to is then disabled', async () => {
        const toolbar = q('.toolbar');
        toolbar.focus();
        openDialog().remove();
        await settle();
        expect(document.activeElement).toBe(toolbar);
        await disable(toolbar);
        await settle();
        expect(document.activeElement).toBe(q('.first table'));
    });

    it('still restores when the window is in the background', async () => {
        const toolbar = q('.toolbar');
        toolbar.focus();
        vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        await disable(toolbar);
        await settle();
        expect(document.activeElement).toBe(q('.first table'));
    });

    it('leaves focus alone when the focused pane has no list yet', async () => {
        q('.first table').remove();
        q('.toolbar').focus();
        q('.toolbar').remove();
        await settle();
        expect(document.activeElement).toBe(document.body);
    });

    it('does not pull focus back after the user has gone elsewhere', async () => {
        q('.toolbar').focus();
        q('.outside').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        (document.activeElement as HTMLElement).blur();
        q('.toolbar').remove();
        await settle();
        expect(document.activeElement).toBe(document.body);
    });

    it('does not pull focus into the explorer after a dialog opened from outside it', async () => {
        q('.outside').focus();
        openDialog().remove();
        await settle();
        expect(document.activeElement).toBe(document.body);
    });

    it('stops watching once destroyed', async () => {
        const toolbar = q('.toolbar');
        const table = q('.first table');
        toolbar.focus();
        fixture.destroy();
        toolbar.remove();
        await settle();
        expect(document.activeElement).not.toBe(table);
    });

    it('drops a pending restore when destroyed', async () => {
        const toolbar = q('.toolbar');
        const table = q('.first table');
        toolbar.focus();
        await disable(toolbar);
        fixture.destroy();
        await settle();
        expect(document.activeElement).not.toBe(table);
    });

    it('focuses the pane\'s list after a click on dead space in the pane', () => {
        (document.activeElement as HTMLElement)?.blur();
        q('.dead-space').click();
        expect(document.activeElement).toBe(q('.first table'));
    });

    it('focuses the pane\'s list when the click gave focus to the region around the explorer', () => {
        root.tabIndex = -1;
        root.focus();
        q('.dead-space').click();
        expect(document.activeElement).toBe(q('.first table'));
    });

    it('leaves focus alone when the click landed on something focusable', () => {
        q('.toolbar').focus();
        q('.toolbar').click();
        expect(document.activeElement).toBe(q('.toolbar'));
    });
});
