import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { AssistantPlaces } from './assistant-places.service';
import { Place, placeIsFile, PlaceLink, PlacePart, placeTitle, placeViewLabel, placeViewTitle } from './place';

/**
 * A line's text with the places in it as links that show them in the explorer, and beside a file an
 * eye that opens it to read as well.
 */
@Component({
    selector: 'app-assistant-places',
    template: `<ng-container *ngFor="let part of parts(); trackBy: trackPart"><ng-container *ngIf="isText(part); else placeLink">{{ part }}</ng-container><ng-template #placeLink>@let link = asLink(part);<span class="assistant-place-pair"><button type="button" class="sv-text-link assistant-place-link" data-testid="assistant-place" [title]="title(link.place)" [attr.data-path]="link.place.path" (click)="open(link.place, $event)">{{ link.label }}</button><ng-container *ngIf="isFile(link.place)">&#x2060;<button type="button" class="assistant-place-view" data-testid="assistant-place-view" [attr.aria-label]="viewLabel(link.place)" [title]="viewTitle(link.place)" (click)="open(link.place, $event, true)"><i class="sv-icon sv-icon-eye" aria-hidden="true"></i></button></ng-container></span></ng-template></ng-container>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class PlaceLinksComponent {
    readonly parts = input.required<PlacePart[]>();

    constructor(private places: AssistantPlaces) {
    }

    /** By what a part says: the same text or place keeps its element across redraws. */
    protected trackPart(index: number, part: PlacePart): string {
        return typeof part === 'string' ? `${index}:${part}` : `${index}:${part.place.connectionId}|${part.place.bucket}|${part.place.path}|${part.label}`;
    }

    protected isText(part: PlacePart): part is string {
        return typeof part === 'string';
    }

    protected asLink(part: PlacePart): PlaceLink {
        return part as PlaceLink;
    }

    protected readonly title = placeTitle;
    protected readonly isFile = placeIsFile;
    protected readonly viewLabel = placeViewLabel;
    protected readonly viewTitle = placeViewTitle;

    /** A link shows the place; its eye (`view`) opens the file as well. Shift: in a new pane. */
    protected open(place: Place, event: MouseEvent, view = false): void {
        this.places.open(place, event.shiftKey, view);
    }
}
