import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ClipboardService } from '../../../service/clipboard.service';
import { publicServerOrigin } from '../../../service/backend-url';
import { CreatedMcpToken } from '../../common/service/dto/CreatedMcpToken';

/** Shows the new app token once. It can't be shown again, so the dialog closes only after Copy. */
@Component({
    selector: 'app-token-created',
    imports: [ButtonModule],
    template: `
        <div class="automation-notice success mb-3" role="status">
            <b>Your token for {{ token.name }}</b>
            <div class="flex align-items-center gap-2 my-2">
                <code class="secret-value surface-card" data-testid="app-token-value">{{ token.token }}</code>
                <button pButton type="button" label="Copy" class="p-button-sm" (click)="copy()"
                        data-testid="app-token-copy"></button>
            </div>
            <span><b class="inline">Copy it now. You won't be able to see it again.</b> We don't keep a copy, so if you
                lose it, create a new token.</span>
        </div>
        <span class="block font-semibold mb-2">Use it in n8n</span>
        <ol class="mt-0 pl-4 line-height-3">
            <li>In n8n, add the <b>StreamVessel Trigger</b> node to a workflow.</li>
            <li>Create a new <b>StreamVessel account</b> credential and choose <b>Access token</b>.</li>
            <li>Paste the token. The server is <code>{{ server }}</code>.</li>
            <li>Pick the folder and turn the workflow on. The first time, n8n tells you to approve its address in
                StreamVessel, under Automations.</li>
        </ol>
        <p class="text-500 text-sm">Don't want to copy a token? In step 2, choose <b>Sign in with StreamVessel</b> instead.</p>
        <div class="flex justify-content-end mt-3">
            <button pButton type="button" label="I've copied it" [disabled]="!copied"
                    [title]="copied ? '' : 'Copy the token first'" (click)="ref.close()"
                    data-testid="app-token-done"></button>
        </div>`,
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['../automations.scss']
})
export class TokenCreatedComponent {
    readonly token: CreatedMcpToken;
    readonly server = publicServerOrigin();
    copied = false;

    constructor(public ref: DynamicDialogRef, config: DynamicDialogConfig<CreatedMcpToken>,
                private clipboard: ClipboardService) {
        this.token = config.data!;
    }

    async copy(): Promise<void> {
        await this.clipboard.copy(this.token.token, 'Token copied');
        this.copied = true;
    }
}
