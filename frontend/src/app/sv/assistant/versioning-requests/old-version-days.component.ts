import { ChangeDetectionStrategy, Component, model, NgModule, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DEFAULT_OLD_VERSION_DAYS, MAX_OLD_VERSION_DAYS } from './versioning-requests.service';

/**
 * "Keep old versions for 30 days · change": the one choice turning versioning on asks for, on the
 * assistant's card and on the owner's request page alike. The days are clamped where they are sent.
 */
@Component({
    selector: 'app-old-version-days',
    template: `
        <ng-container *ngIf="!changing(); else daysInput">Keep old versions for {{ days() }} days ·
            <button type="button" class="sv-text-link" data-testid="old-version-days-change" (click)="changing.set(true)">change</button>
        </ng-container>
        <ng-template #daysInput>
            <label>Keep old versions for
                <input type="number" min="1" [max]="max" class="p-inputtext p-component old-version-days-input"
                       data-testid="old-version-days-input" [ngModel]="days()" (ngModelChange)="days.set($event)"
                       aria-label="Days to keep old versions"> days</label>
        </ng-template>`,
    styles: [`.old-version-days-input { width: 5rem; margin: 0 0.25rem; }`],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class OldVersionDaysComponent {
    readonly days = model(DEFAULT_OLD_VERSION_DAYS);
    protected readonly changing = signal(false);
    protected readonly max = MAX_OLD_VERSION_DAYS;
}

/** Shared by SvModule (the request page) and the lazy assistant panel (its card). */
@NgModule({
    declarations: [OldVersionDaysComponent],
    imports: [CommonModule, FormsModule],
    exports: [OldVersionDaysComponent],
})
export class OldVersionDaysModule {}
