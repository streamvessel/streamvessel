import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { SelectButtonModule } from 'primeng/selectbutton';
import { KEY_HISTORY_OPTIONS, KeyHistoryOption } from '../../service/mcp/mcp-file-permissions';
import { HistoryAccess } from '../../../storage-manager/common/history-access';

/**
 * "What it can do with history": No history, See history, or See and delete forever, apart from
 * the four permissions on the current file. Its own control, so a key that held no history keeps none
 * unless the user picks it. The token dialog and the OAuth consent page both use it.
 */
@Component({
    selector: 'app-mcp-history-choice',
    imports: [ReactiveFormsModule, SelectButtonModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <div class="field" data-testid="mcp-history">
            <span class="block mb-1" [id]="idPrefix + '-label'">What it can do with history</span>
            <p-selectButton [options]="options" [formControl]="control" [allowEmpty]="false"
                            [ariaLabelledBy]="idPrefix + '-label'" optionLabel="label" optionValue="value"
                            data-testid="mcp-history-choice"></p-selectButton>
            <small class="block mt-1" [class.text-500]="control.value !== 'PURGE'"
                   [class.history-purge]="control.value === 'PURGE'" data-testid="mcp-history-consequence">
                {{ consequence }}
            </small>
            <small class="block text-500 mt-1">
                Only on buckets that keep versions, and on a shared connection only where its owner allows history too.
            </small>
        </div>
    `,
    styles: [`
        .history-purge { color: var(--p-warn-strong-color); }
    `]
})
export class McpHistoryChoiceComponent {

    @Input({ required: true }) control!: FormControl<HistoryAccess>;

    /** The choices to show: all three, except on a consent page, where it is what the app asked for. */
    @Input() options: KeyHistoryOption[] = [...KEY_HISTORY_OPTIONS];

    /** Keeps ids apart when two pickers share a page. */
    @Input() idPrefix = 'mcp-history';

    get consequence(): string {
        return KEY_HISTORY_OPTIONS.find(option => option.value === this.control.value)?.consequence ?? '';
    }
}
