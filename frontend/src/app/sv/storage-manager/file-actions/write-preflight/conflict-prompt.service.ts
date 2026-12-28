import { Injectable } from '@angular/core';
import { DialogService } from 'primeng/dynamicdialog';
import { firstValueFrom } from 'rxjs';
import { ActionOverlayService } from '../action-overlay.service';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { ConflictDialogComponent } from './conflict-dialog.component';
import { Conflict, ConflictChoice } from './write-plan';

export interface ConflictQuestion {
    conflicts: readonly Conflict[];
    /** How many files the batch writes, conflicts included; null when that is not known, as
     *  for a copied folder whose contents were not read because nothing of its name was there. */
    total: number | null;
    /** The folder written into, as the user reads it. */
    destination: string;
    /** The bucket is known to keep versions, so a replaced file stays in its history. */
    keepsVersions?: boolean;
}

/** A choice per conflict, by destination key. */
export type ConflictAnswers = ReadonlyMap<string, ConflictChoice>;

/** Asks once per batch, "Skip / Save copies / Replace", and answers for every conflict in it. */
@Injectable()
export class ConflictPromptService {

    constructor(private dialogService: DialogService,
                private overlay: ActionOverlayService,
                private layout: LayoutService) {
    }

    /** Null when the user cancelled: nothing in the batch may be written. */
    async ask(question: ConflictQuestion): Promise<ConflictAnswers | null> {
        const ref = this.dialogService.open(ConflictDialogComponent, {
            header: question.conflicts.length === 1 ? 'This file already exists' : 'These files already exist',
            modal: true,
            closable: true,
            closeOnEscape: true,
            // The dialog focuses Skip itself: PrimeNG would focus the first button, Cancel.
            focusOnShow: false,
            width: '32rem',
            breakpoints: { '640px': '95vw' },
            position: this.layout.isMobile() ? 'bottom' : 'center',
            data: question,
        });
        if (!ref) {
            return null;
        }
        this.overlay.markOpen();
        try {
            const answers = await firstValueFrom(ref.onClose, { defaultValue: undefined });
            return answers instanceof Map ? answers : null;
        } finally {
            this.overlay.markClosed();
        }
    }
}
