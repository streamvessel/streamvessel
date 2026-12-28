import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { ProviderId } from '@stream-vessel/s3-endpoint-kit';

/**
 * The provider chooser at the top of both S3 connection forms, and the S3 and WebDAV choosers
 * on the welcome page.
 */
@Component({
    selector: 'app-provider-tiles',
    templateUrl: './provider-tiles.component.html',
    styleUrls: ['./provider-tiles.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ProviderTilesComponent<T extends string = ProviderId> {
    @Input() selected: T;
    @Input() label = 'Provider';
    @Input({ required: true }) options: readonly { readonly id: T; readonly label: string }[];
    @Output() selectedChange = new EventEmitter<T>();
}
