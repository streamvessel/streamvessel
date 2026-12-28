import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { fileIconClass } from '../file-icon';

@Component({
    selector: 'app-entry-icon',
    templateUrl: './entry-icon.component.html',
    styleUrls: ['./entry-icon.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class EntryIconComponent {
    @Input() isFolder = false;
    /** A bucket: the tree's root when it is the whole bucket. Wins over isFolder. */
    @Input() isBucket = false;
    /** Filename or full key — fileIconClass() reads the type table either way. */
    @Input() name = '';

    get iconClass(): string {
        return fileIconClass(this.name);
    }
}
