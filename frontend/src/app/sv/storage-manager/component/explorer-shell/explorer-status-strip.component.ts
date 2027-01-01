import { Component, DestroyRef, Input, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ClipboardContents, ExplorerClipboardService } from '../../file-actions/clipboard/explorer-clipboard.service';

@Component({
    selector: 'app-explorer-status-strip',
    templateUrl: './explorer-status-strip.component.html',
    styleUrls: ['./explorer-status-strip.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ExplorerStatusStripComponent {

    @Input() selectionCount = 0;
    /** Drawn with nothing selected or held, for what is projected at its end (the assistant, on a phone). */
    @Input() shown = false;

    contents: ClipboardContents | null = null;

    constructor(private clipboard: ExplorerClipboardService, destroyRef: DestroyRef) {
        this.clipboard.contents$
            .pipe(takeUntilDestroyed(destroyRef))
            .subscribe(contents => this.contents = contents);
    }

    verbFor(held: ClipboardContents): string {
        return held.action === 'move' ? 'Cut' : 'Copied';
    }

    labelFor(held: ClipboardContents): string {
        return held.items.length === 1 ? held.items[0].name : `${held.items.length} items`;
    }

    clear(): void {
        this.clipboard.clear();
    }
}
