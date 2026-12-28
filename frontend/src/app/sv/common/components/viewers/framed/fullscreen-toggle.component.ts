import { ChangeDetectionStrategy, Component, Input, NgZone, OnDestroy, inject } from '@angular/core';

/**
 * The app's full-screen button over a framed player, which takes `stage` full screen. Ours, not
 * the frame's: the frame is never allowed to (no `allow="fullscreen"`), so nothing in a file can
 * fill the screen. Draws nothing where the document cannot go full screen.
 */
@Component({
    selector: 'app-fullscreen-toggle',
    template: `
        <button *ngIf="available" type="button"
                [pTooltip]="active ? 'Exit full screen' : 'Full screen'" tooltipPosition="bottom"
                [attr.aria-label]="active ? 'Exit full screen' : 'Full screen'" (click)="toggle()">
            <i class="pi" [class.pi-expand]="!active" [class.pi-window-minimize]="active" aria-hidden="true"></i>
        </button>`,
    styles: [`
        /* Over the picture's top corner: the native controls take the bottom. */
        :host { position: absolute; top: 0.5rem; right: 0.5rem; }
        button {
            width: 2.25rem; height: 2.25rem; display: inline-flex; align-items: center; justify-content: center;
            border: 0; border-radius: 50%; background: rgba(0, 0, 0, 0.55); color: #fff; cursor: pointer;
        }
    `],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class FullscreenToggleComponent implements OnDestroy {
    @Input({ required: true }) stage!: HTMLElement;

    readonly available = !!document.fullscreenEnabled;
    /** Kept from the document's own event, so Esc counts too. */
    active = false;

    private readonly zone = inject(NgZone);
    private readonly listener = () => this.zone.run(() => this.active = document.fullscreenElement === this.stage);

    constructor() {
        this.zone.runOutsideAngular(() => document.addEventListener('fullscreenchange', this.listener));
    }

    ngOnDestroy(): void {
        document.removeEventListener('fullscreenchange', this.listener);
        if (this.active) {
            document.exitFullscreen().catch(() => undefined);
        }
    }

    toggle(): void {
        (this.active ? document.exitFullscreen() : this.stage.requestFullscreen()).catch(() => undefined);
    }
}
