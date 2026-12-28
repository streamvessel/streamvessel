import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { TabsModule } from 'primeng/tabs';
import { TagModule } from 'primeng/tag';
import { ClipboardService } from '../../../../service/clipboard.service';
import {
    AgentEnvVar, agentEnvVars, appSpecSnippet, composeSnippet, envSnippet, SECRET_FROM_ENV_CONFIG, secretFileCommand,
    WORKER_DEPLOY_URL, workerSecretsSnippet, workerServerOverride
} from '../../service/log-agents/log-agent-setup';

/** A secret's value, once: after an agent is created, or a second secret added to rotate. */
@Component({
    selector: 'app-log-agent-secret-banner',
    imports: [ButtonModule, TabsModule, TagModule],
    templateUrl: './log-agent-secret-banner.component.html',
    // The MCP token banner's look, so the two secrets of the page read as the same kind of thing.
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['../mcp/mcp-new-token-banner.component.scss', '../mcp/mcp-connect-kit.component.scss']
})
export class LogAgentSecretBannerComponent {

    @Input() agentName!: string;
    @Input() clientId!: string;
    @Input() secret!: string;
    /** A rotation: the agent already runs on another secret, which still works. */
    @Input() rotation = false;
    @Output() dismiss = new EventEmitter<void>();

    constructor(private clipboard: ClipboardService) {}

    get envVars(): AgentEnvVar[] { return agentEnvVars(this.clientId); }
    get env(): string { return envSnippet(this.clientId); }
    get secretFileCommand(): string { return secretFileCommand(this.secret); }
    get compose(): string { return composeSnippet(this.clientId); }
    get appSpec(): string { return appSpecSnippet(); }
    get workerSecrets(): string { return workerSecretsSnippet(); }
    get workerServer(): string | null { return workerServerOverride(); }
    readonly secretFromEnvConfig = SECRET_FROM_ENV_CONFIG;
    readonly workerDeployUrl = WORKER_DEPLOY_URL;

    copy(value: string, message?: string): Promise<void> {
        return this.clipboard.copy(value, message);
    }
}
