import { Directive, Input } from '@angular/core';

/**
 * Names a `p-progressBar`. PrimeNG renders `role="progressbar"` with its values on the
 * element itself and has no input for a name, so a screen reader announced a bare percentage.
 */
@Directive({
    selector: 'p-progressBar[appProgressLabel]',
    standalone: false,
    host: { '[attr.aria-label]': 'label' },
})
export class ProgressLabelDirective {
    @Input({ alias: 'appProgressLabel', required: true }) label!: string;
}
