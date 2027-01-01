import { Injectable, Injector, Optional } from '@angular/core';
import { AssistantSheet } from '../../assistant-sheet.service';
import { FolderOpener } from '../../../storage-manager/service/folder-opener.service';
import { ExplorerPanesService } from '../../../storage-manager/service/explorer-panes.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { placeFolder, Place } from './place';

export const PLACE_GONE = 'That place isn\'t in your connections.';
export const NO_ROOM = 'No room for another pane: opened it in this one.';

/**
 * Opens a place the assistant named in the explorer: in the focused pane, or a new one. The
 * connection is looked up among the user's own and shared ones; one that is not there says so and
 * opens nothing. Opening reads a folder, nothing more.
 */
@Injectable()
export class AssistantPlaces {

    // FolderOpener is resolved on the first click: it brings the explorer's state, which the chat never needs until then.
    constructor(private injector: Injector, private messages: AppMessagesService,
                // The explorer shell's; absent where the panel is made alone.
                @Optional() private sheet: AssistantSheet | null) {
    }

    /**
     * `view` opens a file to read once it is shown, as a double-click on its row would; a folder
     * only opens. The pane works out which the place is, and what is gone.
     */
    open(place: Place, inNewPane = false, view = false): void {
        // A new pane needs room beside the others (the shell's cap): without it the focused pane shows the place, and says so.
        const noRoom = inNewPane && !this.injector.get(ExplorerPanesService).canAdd;
        // On a phone the sheet covers the pane: it steps aside, before the pane pushes its own history entry.
        // The eye opens the viewer above the sheet, which stays.
        if (!view) this.sheet?.peek();
        this.injector.get(FolderOpener).open(place.connectionId, place.bucket, placeFolder(place),
            { includeShared: true, pane: inNewPane ? 'new' : 'focused', reveal: { id: place.prefix ? placeFolder(place) : place.path, view } })
            .subscribe({
                next: result => {
                    if (result === 'connectionGone') {
                        this.messages.showWarn(PLACE_GONE);
                    } else if (noRoom) {
                        this.messages.showInfo(NO_ROOM);
                    }
                },
                error: () => this.messages.showWarn('That place could not be opened. Try again.'),
            });
    }
}
