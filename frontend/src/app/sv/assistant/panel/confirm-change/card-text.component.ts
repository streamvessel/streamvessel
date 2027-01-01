import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { CardPart, cardParts, CardText } from './confirm-change';

/** The longest value a list row shows whole. */
const CUT_AT = 36;

/**
 * A card's line: the server's words as they are, and each value (a name the user or the model chose) as
 * plain text, isolated from the words around it. A plain value shows whole; one that names a place
 * links to it on one line, cut short with the whole of it on hover.
 */
@Component({
    selector: 'app-card-text',
    // One line: whitespace between the parts would show.
    template: `<ng-container *ngFor="let part of shown()"><ng-container *ngIf="isText(part); else value">{{ asText(part) }}</ng-container><ng-template #value>@let v = asValue(part);<bdi class="card-value" data-testid="card-value" [class.card-value-link]="!!v.link" [title]="v.whole"><app-assistant-places *ngIf="v.link; else plain" [parts]="[v.link]"></app-assistant-places><ng-template #plain>{{ v.value }}</ng-template></bdi></ng-template></ng-container>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class CardTextComponent {
    readonly parts = input.required<readonly CardText[]>();
    /** Cut a long value in the middle, so its end (a file's extension) stays in sight. The whole of it is on hover. */
    readonly cut = input(false);
    /** Values as plain text, never links: for a line drawn inside a button. */
    readonly plain = input(false);

    protected readonly shown = computed(() => {
        const parts = this.plain()
            ? this.parts().map(part => 'value' in part ? { value: part.value } : part)
            : this.parts();
        return cardParts(parts, this.cut() ? CUT_AT : null);
    });

    protected isText(part: CardPart): part is { text: string } {
        return 'text' in part;
    }

    protected asText(part: CardPart): string {
        return (part as { text: string }).text;
    }

    protected asValue(part: CardPart): Extract<CardPart, { value: string }> {
        return part as Extract<CardPart, { value: string }>;
    }
}
