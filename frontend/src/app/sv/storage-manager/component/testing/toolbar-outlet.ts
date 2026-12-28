import { Component, TemplateRef, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ExplorerActionsComponent } from '../explorer-actions/explorer-actions.component';

// Declared by a view, rendered in the shell's toolbar row. Stamping the template here
// is the only place the bindings are observable: bindings inside an embedded view
// evaluate against the component that DECLARED it, not the one that renders it.
@Component({
    template: '<ng-container *ngTemplateOutlet="tpl"></ng-container>',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class ToolbarOutletComponent {
    tpl: TemplateRef<void> | null = null;
}

function stamp(tpl: TemplateRef<void>) {
    const outlet = TestBed.createComponent(ToolbarOutletComponent);
    outlet.componentInstance.tpl = tpl;
    outlet.detectChanges();

    const actions = outlet.debugElement.query(By.directive(ExplorerActionsComponent));
    expect(actions, 'the toolbar template must stamp app-explorer-actions').not.toBeNull();
    return { element: outlet.nativeElement as HTMLElement, actions: actions.componentInstance as ExplorerActionsComponent };
}

/** Declare ToolbarOutletComponent in the TestBed before calling this. */
export function stampToolbar(tpl: TemplateRef<void>): ExplorerActionsComponent {
    return stamp(tpl).actions;
}

/** The stamped toolbar's DOM, for a spec that clicks its buttons. */
export function stampToolbarElement(tpl: TemplateRef<void>): HTMLElement {
    return stamp(tpl).element;
}

/**
 * Clicks each `[data-testid="action-<id>"]` button of the view's stamped toolbar and expects it
 * to run the view method `handlers` names for it, once. The ids in `withSelection` must also be
 * handed `selection`. Each `(output)="handler()"` in the template is reached only this way.
 * It clicks the inner `<button>`, as a user does, and expects it enabled first: the host's
 * `(click)` would run a greyed button's handler too, so the spec sets up a state where every
 * button it names can be used.
 */
export function expectToolbarRunsHandlers(
    view: object, tpl: TemplateRef<void>, handlers: Record<string, string>,
    selection: unknown, withSelection = ['copy', 'cut', 'rename', 'delete'],
): void {
    const spies = Object.fromEntries(Object.entries(handlers).map(([id, method]) =>
        [id, vi.spyOn(view as any, method).mockImplementation(() => undefined)]));
    const element = stampToolbarElement(tpl);
    const button = (id: string) => element.querySelector<HTMLButtonElement>(`[data-testid="action-${id}"] button`);

    for (const id of Object.keys(handlers)) {
        expect.soft(button(id), `${id} is on the toolbar`).not.toBeNull();
        expect.soft(button(id)?.disabled, `${id} can be clicked`).toBe(false);
        button(id)?.click();
        expect.soft(spies[id], `${id} runs ${handlers[id]}`).toHaveBeenCalledTimes(1);
    }
    for (const id of withSelection) {
        expect(spies[id], `${id} gets the selection`).toHaveBeenCalledWith(selection);
    }
}
