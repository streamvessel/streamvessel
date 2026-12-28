import { Component, Input, ChangeDetectionStrategy } from '@angular/core';

/**
 * Carries a tooltip for a control that is disabled.
 *
 * PrimeNG sets `pointer-events: none` on `.p-disabled` and all its descendants, and pTooltip
 * listens for mouseenter — so a tooltip bound on the disabled control itself never fires. This
 * wrapper is an ancestor, so the pointer event reaches it instead.
 *
 * `relative` is load-bearing: the screen-reader copy of the reason is absolutely positioned, and
 * without a positioned ancestor it is laid out against the document, where it escapes the
 * toolbar's horizontal scroll and widens the page.
 */
@Component({
    selector: 'app-deny-tooltip',
    standalone: false,
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <span data-testid="deny-tooltip"
              class="inline-block relative"
              [attr.data-deny]="reason || null"
              [pTooltip]="reason"
              [tooltipDisabled]="!reason"
              tooltipPosition="top">
            <ng-content></ng-content>
            <span *ngIf="reason" class="p-sr-only">{{ reason }}</span>
        </span>`,
})
export class DenyTooltipComponent {
    /** Empty means the control is enabled and no explanation is needed. */
    @Input() reason = '';
}
