import { ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, Output, ViewChild, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { McpConnectKitComponent } from '../../common/components/mcp/mcp-connect-kit.component';
import { CreatedMcpToken } from '../../common/service/dto/CreatedMcpToken';
import { McpClientId, mcpClient } from '../../common/service/mcp/mcp-clients';
import { ClipboardService } from '../../../service/clipboard.service';
import { AiPlace, aiPlaceLabel } from './ai-place';

/**
 * The AI apps panel's step after a key is made: the key, how to give it to the app, and a first
 * prompt. While the key is uncopied, the footer holds the panel's question before leaving.
 */
@Component({
    selector: 'app-ai-key-created',
    imports: [DatePipe, ButtonModule, McpConnectKitComponent],
    templateUrl: './ai-key-created.component.html',
    styleUrls: ['./ai-key-created.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
})
export class AiKeyCreatedComponent {
    private readonly clipboard = inject(ClipboardService);

    @Input({ required: true }) created!: CreatedMcpToken;
    @Input({ required: true }) app!: McpClientId;
    @Input({ required: true }) place!: AiPlace;
    @Input() connectionName?: string;
    @Input() level = '';
    @Input() expiresAt: string | null = null;
    /** The panel's question before something would lose the key, and what would lose it. */
    @Input() confirmingLeave = false;
    @Input() leaving: 'close' | 'page' = 'close';

    /** The key went to the app: copied, or sent with a one-click link. */
    @Output() handedOff = new EventEmitter<void>();
    @Output() done = new EventEmitter<void>();
    @Output() leaveAnyway = new EventEmitter<void>();
    @Output() stay = new EventEmitter<void>();

    promptCopied = false;

    /** The question takes focus as it appears, on its safe answer, so a keyboard or screen reader meets it. */
    @ViewChild('stayButton') set stayButton(button: ElementRef<HTMLButtonElement> | undefined) {
        button?.nativeElement.focus();
    }

    get appName(): string { return mcpClient(this.app)?.name ?? 'the app'; }
    get placeLabel(): string { return aiPlaceLabel(this.place); }

    get starterPrompt(): string {
        const connection = this.connectionName ?? 'the connection';
        if (!this.place.bucket) {
            return `Use the Stream Vessel tools. Work in connection ${connection}. Start by listing its buckets.`;
        }
        if (!this.place.keyPrefix) {
            return `Use the Stream Vessel tools. Work in connection ${connection}, bucket ${this.place.bucket}. Start by listing it.`;
        }
        return `Use the Stream Vessel tools. Work in connection ${connection}, bucket ${this.place.bucket}, `
            + `folder ${this.place.keyPrefix}. Start by listing that folder.`;
    }

    async copyKey(): Promise<void> {
        if (await this.clipboard.tryCopy(this.created.token, 'Key copied')) { this.handedOff.emit(); }
    }

    async copyPrompt(): Promise<void> {
        this.promptCopied = await this.clipboard.tryCopy(this.starterPrompt, 'Prompt copied');
    }
}
