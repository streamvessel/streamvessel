import { ChangeDetectionStrategy, Component, inject, Injectable } from '@angular/core';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { firstValueFrom } from 'rxjs';
import { formatBytes } from '../../common/format-bytes';

/** 'cancel' also for the close icon and Escape. */
export type LargeFileAnswer = 'saveAs' | 'download' | 'cancel';

/** A large file the browser cannot fetch by itself: Save as… writes it to disk as it arrives,
 *  Download would read it whole first. */
@Component({
    selector: 'app-large-file-prompt',
    template: `
        <p class="large-file-text" data-testid="large-file-text">“{{ data.name }}” is {{ size }}, and the browser can't
            download it from this storage directly. Save as… writes it to disk as it arrives. Download reads the whole
            file first, which can fail for a file this large.</p>
        <div class="large-file-actions">
            <button pButton type="button" label="Download anyway" class="p-button-text" data-testid="large-file-download"
                    (click)="answer('download')"></button>
            <button pButton type="button" label="Save as…" data-testid="large-file-save-as"
                    (click)="answer('saveAs')"></button>
        </div>
    `,
    styles: [`
        .large-file-text { margin: 0 0 1rem; line-height: 1.5; overflow-wrap: anywhere; }
        .large-file-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.5rem; }
    `],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class LargeFilePromptComponent {
    readonly data = inject<DynamicDialogConfig<{ name: string; size: number }>>(DynamicDialogConfig).data!;
    readonly size = formatBytes(this.data.size);
    private readonly ref = inject(DynamicDialogRef);

    answer(answer: LargeFileAnswer): void {
        this.ref.close(answer);
    }
}

/** Opens the question and answers once it closes. A dialog of its own, not the shared confirm: it
 *  can come seconds after the click, and would replace a question the user is reading by then. */
@Injectable()
export class LargeFilePrompt {
    constructor(private dialogService: DialogService) {
    }

    ask(name: string, size: number): Promise<LargeFileAnswer> {
        const ref = this.dialogService.open(LargeFilePromptComponent, {
            header: 'Save this large file as…?',
            modal: true,
            width: 'min(32rem, 95vw)',
            data: { name, size },
        });
        return firstValueFrom(ref.onClose, { defaultValue: undefined }).then(answer => answer ?? 'cancel');
    }
}
