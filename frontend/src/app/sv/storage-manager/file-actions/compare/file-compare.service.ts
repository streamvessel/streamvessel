import { Injectable, inject } from '@angular/core';
import { DialogService } from 'primeng/dynamicdialog';
import { ActionOverlayService } from '../action-overlay.service';
import { viewerWindowConfig } from '../file-viewer/viewer-dialogs';
import { ComparePair } from './compare-side';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { CompareOffer, CompareSelection } from './compare-selection.service';
import { SHEET_WINDOW_CLASS } from '../../common/sheet-window';
import { COMPARE_WINDOW_CLASS, FileDiffComponent, FileDiffData } from './file-diff/file-diff.component';

/**
 * Comparing, as the action layer offers it (`ActionsService.compare`): what the toolbar's Compare
 * opens for a selection, and the window a comparison opens in, the size of the viewer's and counted
 * as an open overlay. Which file was chosen first is `CompareSelection`'s, a root service, so a
 * file chosen in one pane is there in every other.
 */
@Injectable()
export class FileCompareService {
    private readonly dialogService = inject(DialogService);
    private readonly overlay = inject(ActionOverlayService);
    private readonly selection = inject(CompareSelection);

    /** What the toolbar's Compare opens for `items`, or why not. */
    offer(scope: ConnectionScope | null | undefined, items: readonly ExplorerItem[]): CompareOffer {
        return this.selection.offer(scope, items);
    }

    /** Opens what `offer` answered, when it names a pair. */
    openOffer(offer: CompareOffer | null): void {
        if (offer && 'pair' in offer) { this.open(offer.pair); }
    }

    open(pair: ComparePair | null): void {
        if (!pair) { return; }
        // The viewer window's rules at its own size. The window answers Esc itself (FileDiffComponent),
        // so a viewer it was opened over never takes the same key as its own.
        const ref = this.dialogService.open(FileDiffComponent, {
            ...viewerWindowConfig<FileDiffData>({ pair }),
            styleClass: `${COMPARE_WINDOW_CLASS} ${SHEET_WINDOW_CLASS}`,
        });
        if (!ref) { return; }
        this.overlay.markOpen();
        ref.onClose.subscribe(() => this.overlay.markClosed());
    }
}
