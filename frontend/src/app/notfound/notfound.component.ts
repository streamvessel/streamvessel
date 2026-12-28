import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { ColorSchemeService } from '../service/color-scheme.service';
import { logoSrc } from '../layout/logo';

@Component({
    selector: 'app-notfound',
    templateUrl: './notfound.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class NotfoundComponent {
    readonly scheme = inject(ColorSchemeService);
    readonly logoSrc = logoSrc;
}
