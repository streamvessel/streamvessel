import { Component, inject, Injectable, ChangeDetectionStrategy } from '@angular/core';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { firstValueFrom } from 'rxjs';
import { BrowserReadBlocked } from './browser-read-blocked';

export interface CorsPauseData {
    failure: BrowserReadBlocked;
    /** For the header: `Saving 40 files to “Exports”`. */
    doing: string;
}

/** 'cancel' also for the close icon and Escape. */
export type CorsPauseAnswer = 'continue' | 'cancel';

/** A multi-file download paused on its refused first file: the fix continues it, Cancel stops it. */
@Component({
    selector: 'app-cors-pause',
    template: `
        <p class="cors-pause-lead" data-testid="cors-pause-lead">Nothing has been saved yet.</p>
        <app-cors-remedy [failure]="data.failure" place="multi_download" subject="files" [offersDownload]="false"
                         (fixed)="answer('continue')" (retry)="answer('continue')"></app-cors-remedy>
        <div class="cors-pause-actions">
            <button pButton type="button" label="Cancel" class="p-button-text" data-testid="cors-pause-cancel"
                    (click)="answer('cancel')"></button>
        </div>
    `,
    styles: [`
        .cors-pause-lead { margin: 0 0 0.5rem; }
        .cors-pause-actions { display: flex; justify-content: flex-end; }
    `],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class CorsPauseComponent {
    readonly data = inject<DynamicDialogConfig<CorsPauseData>>(DynamicDialogConfig).data!;
    private readonly ref = inject(DynamicDialogRef);

    answer(answer: CorsPauseAnswer): void {
        this.ref.close(answer);
    }
}

/** Opens the pause and answers once it closes. */
@Injectable()
export class CorsPausePrompt {
    constructor(private dialogService: DialogService) {
    }

    ask(data: CorsPauseData): Promise<CorsPauseAnswer> {
        const ref = this.dialogService.open(CorsPauseComponent, {
            header: `${data.doing} paused`,
            modal: true,
            width: 'min(34rem, 95vw)',
            data,
        });
        return firstValueFrom(ref.onClose, { defaultValue: undefined })
            .then(answer => answer === 'continue' ? 'continue' : 'cancel');
    }
}
