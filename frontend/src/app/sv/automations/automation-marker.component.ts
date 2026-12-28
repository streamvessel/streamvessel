import { ChangeDetectionStrategy, Component, Input, OnChanges } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { Observable, map, of } from 'rxjs';
import { TooltipModule } from 'primeng/tooltip';
import { StorageRef } from '../storage-manager/common/connection-scope';
import { WatchedFoldersService } from './watched-folders.service';

/** Lightning icon on a folder an automation watches; nothing otherwise. */
@Component({
    selector: 'app-automation-marker',
    imports: [AsyncPipe, TooltipModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (tooltip$ | async; as tooltip) {
            <i class="sv-icon sv-icon-zap text-primary ml-2 flex-shrink-0" role="img" [attr.aria-label]="tooltip"
               [pTooltip]="tooltip" tooltipPosition="top" data-testid="automation-marker"></i>
        }`
})
export class AutomationMarkerComponent implements OnChanges {

    @Input() storage: StorageRef | null = null;
    /** Absolute folder key; '' for the bucket root. */
    @Input() folderId = '';

    tooltip$: Observable<string | null> = of(null);

    constructor(private watched: WatchedFoldersService) {
    }

    ngOnChanges(): void {
        const storage = this.storage;
        this.tooltip$ = !storage?.rootId ? of(null)
            : this.watched.watching(storage.connectionId, storage.rootId, this.folderId).pipe(
                map(list => list.length === 0 ? null
                    : list.length === 1 ? `Watched by the automation “${list[0].name}”`
                        : `Watched by ${list.length} automations`));
    }
}
