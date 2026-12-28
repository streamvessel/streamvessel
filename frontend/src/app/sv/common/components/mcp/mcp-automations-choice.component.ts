import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { SelectButtonModule } from 'primeng/selectbutton';
import { McpAutomationPermission } from '../../service/dto/McpToken';
import { AGENT_AUTOMATION_OPTIONS } from '../../service/mcp/mcp-file-permissions';

/**
 * "What it can do with automations", apart from file access: neither implies the other. The token
 * dialog and the MCP consent screen both use it.
 */
@Component({
    selector: 'app-mcp-automations-choice',
    imports: [ReactiveFormsModule, SelectButtonModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    template: `
        <div class="field">
            <span class="block mb-1" id="mcp-automations-choice-label">What it can do with automations</span>
            <p-selectButton [options]="options" [formControl]="control" [allowEmpty]="false"
                            ariaLabelledBy="mcp-automations-choice-label" optionLabel="label" optionValue="value"
                            data-testid="mcp-automations-choice"></p-selectButton>
            <small class="block text-500 mt-1">
                Manage means it can set up, change and delete automations that send new files to an app.
                Revoking the {{ credential }} deletes the automations it set up.
            </small>
        </div>
    `
})
export class McpAutomationsChoiceComponent {

    @Input({ required: true }) control!: FormControl<McpAutomationPermission>;

    /** What is being granted, in the sentence that names it. */
    @Input() credential: 'token' | 'connection' = 'token';

    readonly options = AGENT_AUTOMATION_OPTIONS;
}
