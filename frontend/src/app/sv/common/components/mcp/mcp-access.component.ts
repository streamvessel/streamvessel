import { Component, DestroyRef, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, catchError, of, take } from 'rxjs';
import { AuthService } from '../../../../service/auth.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { DynamicDialogModule, DialogService } from 'primeng/dynamicdialog';
import { provideDialogService } from '../../../../service/app-dialog.service';
import { MessageModule } from 'primeng/message';
import { DialogModule } from 'primeng/dialog';
import { TooltipModule } from 'primeng/tooltip';
import { ConfirmationService, MessageService } from 'primeng/api';
import { McpTokenService } from '../../service/mcp/mcp-token.service';
import { isAppToken, isOAuthConnection, McpToken, McpTokenScope } from '../../service/dto/McpToken';
import { tokenStatus } from '../../service/mcp/mcp-token-status';
import { RouterLink } from '@angular/router';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { AutomationApiService } from '../../../automations/automation-api.service';
import { Automation } from '../../../automations/automation';
import { automationsBy, countByToken, revokeConfirmation } from '../../../automations/automation-tokens';
import { CreatedMcpToken } from '../../service/dto/CreatedMcpToken';
import { McpTokenListComponent } from './mcp-token-list.component';
import { McpConnectKitComponent } from './mcp-connect-kit.component';
import { CreateMcpTokenComponent } from './create-mcp-token.component';
import { McpNewTokenBannerComponent } from './mcp-new-token-banner.component';
import { McpAuditSettingsComponent } from './mcp-audit-settings.component';
import { McpTrustedRedirectsComponent } from './mcp-trusted-redirects.component';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { FolderOpener } from '../../../storage-manager/service/folder-opener.service';

@Component({
    selector: 'app-mcp-access',
    imports: [
        ButtonModule, ConfirmDialogModule, DynamicDialogModule, DialogModule, MessageModule,
        TooltipModule, RouterLink,
        McpTokenListComponent, McpConnectKitComponent, McpNewTokenBannerComponent,
        McpAuditSettingsComponent, McpTrustedRedirectsComponent
    ],
    providers: [provideDialogService(), ConfirmationService, FolderOpener],
    templateUrl: './mcp-access.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./mcp-access.component.scss']
})
export class McpAccessComponent implements OnInit {

    /** The tokens the user minted, and the connections AI clients made through OAuth, split once per
     *  load: the two read differently, and only the first has a secret the user ever held. */
    personalTokens: McpToken[] = [];
    connectedApps: McpToken[] = [];
    /** Keys and apps in one list, as the server ordered them: the ones that still work, and the rest. */
    activeTokens: McpToken[] = [];
    inactiveTokens: McpToken[] = [];
    /** The connect kit's dialog, once the page has a key or app to list instead. */
    connectOpen = false;
    loading = false;
    loadFailed = false;
    /** Whether a list has come back since sign-in: until then, "no tokens" means "not known yet". */
    loaded = false;
    /** Read by a live region that is always on the page, so a token appearing is announced. */
    announcement = '';
    newToken: string | null = null;
    newTokenId: string | null = null;
    newTokenExpiresAt: string | null = null;
    connectionNames: Record<string, string> | null = null;
    signedIn = false;
    /** When on, app tokens (n8n) move to App access on the Automations page. Read per use: the
     *  server's answer can change while the page is open. */
    get automationsOn(): boolean { return this.server.shown('automations'); }
    /** Automations set up per token id; null when automations are off. */
    automationCounts: Record<string, number> | null = null;
    private automations: Automation[] = [];
    private automationsSub?: Subscription;

    private readonly destroyRef = inject(DestroyRef);
    private listSub?: Subscription;
    private promptReported = false;
    private namesSub?: Subscription;

    constructor(private mcpTokenService: McpTokenService,
                private dialogService: DialogService,
                private confirmationService: ConfirmationService,
                private messageService: MessageService,
                private auth: AuthService,
                private analytics: AnalyticsService,
                private connectionService: S3BackendConnectionService,
                private automationApi: AutomationApiService,
                private server: ServerFeatures,
                private folderOpener: FolderOpener) {
    }

    ngOnInit(): void {
        // This tab's cached answer is never refreshed on its own, so a session that became
        // valid elsewhere would leave a signed-in user reading an invitation to sign in.
        this.auth.isUserLoggedIn().pipe(take(1))
            .subscribe(signedIn => { if (signedIn) this.auth.sessionChanged(true); });

        this.auth.signedIn$
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(signedIn => {
                this.signedIn = signedIn;
                if (signedIn) {
                    this.promptReported = false;
                    this.load();
                } else if (!this.promptReported) {
                    this.promptReported = true;
                    this.analytics.trackSignInPromptShown('mcp');
                }
            });
    }

    signIn(): void {
        this.analytics.trackSignInPromptClicked('mcp');
        this.auth.login('/mcp', 'mcp');
    }

    load(): void {
        this.loadAutomations();
        this.listSub?.unsubscribe();
        this.loading = true;
        this.loadFailed = false;
        this.listSub = this.mcpTokenService.list()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: tokens => {
                    this.connectedApps = tokens.filter(isOAuthConnection);
                    const shown = tokens.filter(token => isOAuthConnection(token) || !(this.automationsOn && isAppToken(token)));
                    this.personalTokens = shown.filter(token => !isOAuthConnection(token));
                    this.activeTokens = shown.filter(token => tokenStatus(token) === 'ACTIVE');
                    this.inactiveTokens = shown.filter(token => tokenStatus(token) !== 'ACTIVE');
                    this.loading = false;
                    this.loaded = true;
                    this.loadConnectionNames();
                },
                error: () => { this.loading = false; this.loadFailed = true; this.showGenericError(); }
            });
    }

    openConnect(): void {
        this.connectOpen = true;
    }

    /** The kit's "create a key" step, from its dialog: one dialog at a time. */
    createFromKit(): void {
        this.connectOpen = false;
        this.openCreate();
    }

    openPlace(place: McpTokenScope): void {
        if (!place.bucket) return;
        this.folderOpener.open(place.connectionId, place.bucket, place.keyPrefix ?? '', { includeShared: true })
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: result => {
                    if (result === 'connectionGone') {
                        this.messageService.add({
                            severity: 'warn', summary: 'Connection not found',
                            detail: 'This connection is no longer on your account.'
                        });
                    }
                },
                error: () => this.showGenericError()
            });
    }

    openCreate(): void {
        // The dialog owns the mint: dismissing it mid-request would abort the POST
        // after the backend may have committed, orphaning an uncopyable token.
        const ref = this.dialogService.open(CreateMcpTokenComponent, {
            header: 'New key', width: 'min(36rem, 95vw)',
            closable: false, closeOnEscape: false
        });
        // PrimeNG returns null while a dialog of this type is still tearing down.
        if (!ref) return;
        ref.onClose
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe((created?: CreatedMcpToken) => {
                if (!created) return;
                this.newToken = created.token;
                this.newTokenId = created.id;
                this.newTokenExpiresAt = created.expiresAt ?? null;
                this.announcement = 'Key created. Copy it now: it is never shown again.';
                this.load();
                window.scrollTo({ top: 0, behavior: 'smooth' });
            });
    }

    /** Nothing set up yet: the page leads with the two ways in rather than an empty table. */
    get firstVisit(): boolean {
        return this.loaded && !this.loadFailed && !this.personalTokens.length && !this.connectedApps.length;
    }

    dismissNewToken(): void {
        this.announcement = '';
        this.newToken = null;
        this.newTokenId = null;
        this.newTokenExpiresAt = null;
    }

    confirmRevoke(tokenId: string): void {
        const app = this.connectedApps.find(token => token.id === tokenId);
        const token = app ?? this.personalTokens.find(t => t.id === tokenId);
        const made = token ? automationsBy(token, this.automations) : [];
        // Revoking deletes the token's automations, so name them.
        const warning = made.length ? revokeConfirmation(token!, made) : null;
        // Named, and red: the one step on this page that cannot be undone.
        this.confirmationService.confirm({
            header: app ? `Disconnect ${app.name}?` : token ? `Revoke ${token.name}?` : 'Revoke this key?',
            message: warning
                ? [`${warning.message} ${made.map(a => a.name).join(', ')}.`, warning.note].filter(Boolean).join(' ')
                : app
                    ? 'It loses access immediately. To use it again, connect it again from the app.'
                    : 'Any app using it will stop working immediately. This cannot be undone.',
            acceptLabel: warning?.acceptLabel ?? (app ? 'Disconnect' : 'Revoke'),
            rejectLabel: 'Cancel',
            acceptButtonStyleClass: 'p-button-danger',
            rejectButtonStyleClass: 'p-button-text',
            accept: () => this.revoke(tokenId, !!app)
        });
    }

    private revoke(tokenId: string, app: boolean): void {
        this.mcpTokenService.revoke(tokenId)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: () => {
                    this.clearIfRevealed(tokenId);
                    this.load();
                },
                error: error => {
                    if (error?.status === 404) {
                        this.clearIfRevealed(tokenId);
                        this.messageService.add({
                            severity: 'warn',
                            summary: app ? 'Connection not found' : 'Key not found',
                            detail: app ? 'It may already have been disconnected.' : 'It may already have been revoked.'
                        });
                    } else {
                        this.showGenericError();
                    }
                    this.load();
                }
            });
    }

    /** With every load that lists a scoped token or app, not once per page: a connection can be
     *  added, renamed, deleted or unshared in another tab, and the account can change under this
     *  one. A page of whole-account tokens and apps needs no names. */
    private loadConnectionNames(): void {
        this.namesSub?.unsubscribe();
        const scoped = [...this.personalTokens, ...this.connectedApps].filter(token => token.scopes?.length);
        if (!scoped.length) return;
        // Held over the refresh only while it names every scoped connection: otherwise a token just
        // minted on one added elsewhere, or a different account's, reads as "Unavailable" until
        // the answer lands. Unknown reads as the neutral "Connection" instead.
        const names = this.connectionNames;
        if (scoped.some(token => token.scopes.some(scope => !names?.[scope.connectionId]))) {
            this.connectionNames = null;
        }
        this.namesSub = this.connectionService.getConnections(true)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: connections => this.connectionNames =
                    Object.fromEntries(connections.map(c => [c.connectionId, c.connectionName])),
                // Neither 'unavailable' nor an old name is known to be true any more.
                error: () => this.connectionNames = null
            });
    }

    private loadAutomations(): void {
        if (!this.automationsOn) return;
        this.automationsSub?.unsubscribe();
        this.automationsSub = this.automationApi.list()
            .pipe(catchError(() => of(null)), takeUntilDestroyed(this.destroyRef))
            .subscribe(page => {
                this.automations = page?.items ?? [];
                this.automationCounts = countByToken(this.automations);
            });
    }

    private clearIfRevealed(tokenId: string): void {
        if (tokenId === this.newTokenId) this.dismissNewToken();
    }

    private showGenericError(): void {
        this.messageService.add({ severity: 'error', summary: 'Something went wrong...' });
    }
}
