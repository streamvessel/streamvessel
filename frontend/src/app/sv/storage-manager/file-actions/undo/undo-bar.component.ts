import { Component, HostListener, Inject, ChangeDetectionStrategy } from '@angular/core';
import { combineLatest, map, Observable } from 'rxjs';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { BackgroundPanelSlotsService } from '../../common/background-panel-slots.service';
import { UndoService } from './undo.service';
import { letThrough } from '../../common/keyboard/let-through';
import { KEY_PLATFORM, KeyPlatform } from '../../common/keyboard/key-platform';

const BOTTOM_PX = 24;

/**
 * The bar that offers Undo after a move, a rename or a delete. Ctrl+Z (Cmd+Z) undoes too, unless
 * the focus is in a field, where it belongs to the field.
 */
@Component({
    selector: 'app-undo-bar',
    template: `
        <div *ngIf="undo.offer$ | async as offer" class="undo-bar" role="status" data-testid="undo-bar"
             [style.bottom.px]="bottom$ | async">
            <span class="undo-message" data-testid="undo-message">{{ offer.message }}<ng-container *ngIf="offer.note">. <span
                data-testid="undo-note">{{ offer.note }}</span></ng-container></span>
            <button pButton type="button" class="p-button-text p-button-sm undo-action" label="Undo"
                    data-testid="undo-action" (click)="undo.undo()"></button>
            <button pButton type="button" class="p-button-text p-button-rounded p-button-sm undo-close"
                    icon="pi pi-times" aria-label="Dismiss" data-testid="undo-dismiss"
                    (click)="undo.settle()"></button>
            <!-- The time left, as a bar that runs down: CSS keeps it off change detection. -->
            <div class="undo-time" [style.animation-duration.ms]="offer.lifeMs"></div>
        </div>
    `,
    styles: [`
        .undo-bar {
            position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2000;
            display: flex; align-items: center; gap: .25rem; min-width: 18rem; max-width: calc(100vw - 2rem);
            padding: .5rem .5rem .5rem 1rem; border-radius: 6px; overflow: hidden;
            background: var(--p-inverse-background); color: var(--p-inverse-color);
            box-shadow: 0 4px 12px rgba(0, 0, 0, .25);
        }
        .undo-message { flex: 1 1 auto; overflow-wrap: anywhere; }
        .undo-bar ::ng-deep .undo-action.p-button { color: var(--p-inverse-accent-color); font-weight: 700; }
        .undo-bar ::ng-deep .undo-close.p-button { color: var(--p-inverse-muted-color); }
        .undo-time {
            position: absolute; left: 0; bottom: 0; height: 3px; width: 100%;
            background: var(--p-inverse-mark-color); transform-origin: left;
            animation-name: undo-run-down; animation-timing-function: linear; animation-fill-mode: forwards;
        }
        @keyframes undo-run-down { from { transform: scaleX(1); } to { transform: scaleX(0); } }
        @media (prefers-reduced-motion: reduce) { .undo-time { animation: none; } }
    `],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class UndoBarComponent {

    /**
     * Above the upload and transfer panels where the screen is too narrow for both side by side:
     * a phone docks them along the bottom, where they would cover the Undo they came with.
     */
    readonly bottom$: Observable<number>;

    constructor(readonly undo: UndoService, layout: LayoutService, panels: BackgroundPanelSlotsService,
                @Inject(KEY_PLATFORM) private platform: KeyPlatform) {
        this.bottom$ = combineLatest([layout.isNarrow$, panels.offsetFor(Number.MAX_SAFE_INTEGER)])
            .pipe(map(([narrow, stacked]) => BOTTOM_PX + (narrow ? stacked : 0)));
    }

    @HostListener('document:keydown', ['$event'])
    onKeydown(event: KeyboardEvent): void {
        const mod = this.platform === 'mac' ? event.metaKey : event.ctrlKey;
        // letThrough: a field, an open dialog or menu, or an IME composition keeps the key.
        if (!this.undo.current || !mod || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z'
            || letThrough(event, document)) {
            return;
        }
        event.preventDefault();
        this.undo.undo();
    }
}
