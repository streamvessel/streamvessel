import { Component, DestroyRef, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { Observable, Subscription } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { MessageModule } from 'primeng/message';
import { TooltipModule } from 'primeng/tooltip';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { DynamicDialogModule, DialogService } from 'primeng/dynamicdialog';
import { provideDialogService } from '../../../../service/app-dialog.service';
import { ConfirmationService, MessageService } from 'primeng/api';
import { LogAgentService } from '../../service/log-agents/log-agent.service';
import { LogAgentOpener } from '../../service/log-agents/log-agent-opener.service';
import { FolderOpener } from '../../../storage-manager/service/folder-opener.service';
import { CreatedLogAgent, LogAgent, LogAgentSecret } from '../../service/dto/LogAgent';
import { agentFolder, isLiveSecret, liveSecretCount, MAX_LIVE_SECRETS } from '../../service/log-agents/log-agent-setup';
import { packagedApp } from '../../../../service/target';
import { backendHostLabel } from '../../../../service/backend-url';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { CreateLogAgentComponent } from './create-log-agent.component';
import { LogAgentSecretBannerComponent } from './log-agent-secret-banner.component';

interface RevealedSecret {
    agentId: string;
    agentName: string;
    clientId: string;
    secretId: string | null;
    value: string;
    rotation: boolean;
}

/** Log agents: a client id and secret that upload logs into one folder of the
 *  user's own bucket. Rendered on the MCP access page, signed in, behind LOG_AGENTS. */
@Component({
    selector: 'app-log-agents',
    imports: [
        ButtonModule, TableModule, TagModule, MessageModule, TooltipModule, ConfirmDialogModule,
        DynamicDialogModule, DatePipe, LogAgentSecretBannerComponent
    ],
    // Its own: the page's confirm dialog would otherwise answer these confirmations too.
    providers: [provideDialogService(), ConfirmationService, LogAgentOpener, FolderOpener],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './log-agents.component.html'
})
export class LogAgentsComponent implements OnInit {

    agents: LogAgent[] = [];
    loading = false;
    loadFailed = false;
    revealed: RevealedSecret | null = null;
    /** The agent whose second secret is being minted: a double click would mint two, and the
     *  second answer would hide the first secret for good. */
    addingSecretFor: string | null = null;
    connectionNames: Record<string, string> | null = null;

    /** Creating an agent or a secret takes a browser session, which a packaged app does not hold:
     *  The server refuses its client token there, so a stolen one cannot mint write credentials. */
    readonly canMint = !packagedApp();
    readonly maxLiveSecrets = MAX_LIVE_SECRETS;
    readonly folder = agentFolder;
    readonly live = (secret: LogAgentSecret) => isLiveSecret(secret);

    // Read per call: the server can change while signed out, and this page outlives no sign-in.
    get webHost(): string { return backendHostLabel(); }

    private readonly destroyRef = inject(DestroyRef);
    private listSub?: Subscription;

    constructor(private service: LogAgentService,
                private opener: LogAgentOpener,
                private dialogService: DialogService,
                private confirmationService: ConfirmationService,
                private messageService: MessageService,
                private connectionService: S3BackendConnectionService) {}

    ngOnInit(): void {
        this.load();
    }

    load(): void {
        this.listSub?.unsubscribe();
        this.loading = true;
        this.loadFailed = false;
        this.listSub = this.service.list()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: agents => {
                    this.agents = agents;
                    this.loading = false;
                    if (agents.length) this.loadConnectionNames();
                },
                error: () => { this.loading = false; this.loadFailed = true; }
            });
    }

    isRevoked(agent: LogAgent): boolean {
        return !!agent.revokedAt;
    }

    canAddSecret(agent: LogAgent): boolean {
        return this.canMint && !this.isRevoked(agent) && liveSecretCount(agent) < MAX_LIVE_SECRETS;
    }

    connectionLabel(agent: LogAgent): string {
        const names = this.connectionNames;
        return names ? names[agent.connectionId] ?? 'Unavailable connection' : 'Connection';
    }

    openCreate(): void {
        // The dialog owns the create: dismissing it mid-request would abort the POST after the
        // backend may have committed, leaving an agent whose secret nobody saw.
        const ref = this.dialogService.open(CreateLogAgentComponent, {
            header: 'New log agent', width: 'min(36rem, 95vw)',
            closable: false, closeOnEscape: false
        });
        // PrimeNG returns null while a dialog of this type is still tearing down.
        if (!ref) return;
        ref.onClose
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe((created?: CreatedLogAgent) => {
                if (!created) return;
                this.revealed = {
                    agentId: created.agent.id, agentName: created.agent.name, clientId: created.clientId,
                    secretId: created.agent.secrets[0]?.id ?? null, value: created.clientSecret, rotation: false
                };
                this.load();
            });
    }

    addSecret(agent: LogAgent): void {
        if (this.addingSecretFor) return;
        this.addingSecretFor = agent.id;
        this.service.addSecret(agent.id)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: created => {
                    this.addingSecretFor = null;
                    this.revealed = {
                        agentId: agent.id, agentName: agent.name, clientId: agent.clientId,
                        secretId: created.secret.id, value: created.clientSecret, rotation: true
                    };
                    this.load();
                },
                error: error => {
                    this.addingSecretFor = null;
                    // the server's 409: two live already, or the agent was revoked meanwhile.
                    if (error?.status === 409) {
                        this.messageService.add({
                            severity: 'warn', summary: 'This agent already has two secrets',
                            detail: 'Delete the one you are rotating away from first.'
                        });
                    } else {
                        this.showGenericError();
                    }
                    this.load();
                }
            });
    }

    dismissSecret(): void {
        this.revealed = null;
    }

    confirmDeleteSecret(agent: LogAgent, secret: LogAgentSecret): void {
        const last = agent.secrets.filter(s => s.id !== secret.id && isLiveSecret(s)).length === 0;
        this.confirmationService.confirm({
            header: 'Delete this secret?',
            message: last
                ? `It is the only secret ${agent.name} has: every agent using it stops uploading until you add a new one.`
                : 'Agents still using it stop uploading within 15 minutes. This cannot be undone.',
            acceptLabel: 'Delete',
            rejectLabel: 'Cancel',
            accept: () => this.run(this.service.deleteSecret(agent.id, secret.id), secret.id, 'Secret not found')
        });
    }

    confirmRevoke(agent: LogAgent): void {
        this.confirmationService.confirm({
            header: `Revoke ${agent.name}?`,
            message: 'Every agent using its client id stops uploading. The logs it already wrote stay in your bucket. '
                + 'This cannot be undone.',
            acceptLabel: 'Revoke',
            rejectLabel: 'Cancel',
            accept: () => this.run(this.service.revoke(agent.id), null, 'Agent not found', agent.id)
        });
    }

    openLogs(agent: LogAgent): void {
        this.opener.open(agent)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: result => {
                    if (result === 'connectionGone') {
                        this.messageService.add({
                            severity: 'warn', summary: 'Connection not found',
                            detail: 'The connection this agent writes to is no longer on your account.'
                        });
                    }
                },
                error: () => this.showGenericError()
            });
    }

    private run(request: Observable<void>, secretId: string | null,
                notFound: string, agentId?: string): void {
        request.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: () => { this.clearIfRevealed(secretId, agentId); this.load(); },
                error: error => {
                    if (error?.status === 404) {
                        this.clearIfRevealed(secretId, agentId);
                        this.messageService.add({ severity: 'warn', summary: notFound, detail: 'It may already be gone.' });
                    } else {
                        this.showGenericError();
                    }
                    this.load();
                }
            });
    }

    /** A secret on screen that no longer works must not stay there to be copied. */
    private clearIfRevealed(secretId: string | null, agentId?: string): void {
        if (!this.revealed) return;
        if ((secretId && this.revealed.secretId === secretId) || this.revealed.agentId === agentId) this.revealed = null;
    }

    private loadConnectionNames(): void {
        this.connectionService.getConnections()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: connections => this.connectionNames =
                    Object.fromEntries(connections.map(c => [c.connectionId, c.connectionName])),
                error: () => this.connectionNames = null
            });
    }

    private showGenericError(): void {
        this.messageService.add({ severity: 'error', summary: 'Something went wrong...' });
    }
}
