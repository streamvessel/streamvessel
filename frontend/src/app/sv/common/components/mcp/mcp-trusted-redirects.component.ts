import { Component, DestroyRef, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { ConfirmationService, MessageService } from 'primeng/api';
import { McpTrustedRedirectService } from '../../service/mcp/mcp-trusted-redirect.service';
import { McpTrustedRedirectUri } from '../../service/dto/McpTrustedRedirectUri';
import { usesClientToken } from '../../../../service/client-token';
import { backendHostLabel } from '../../../../service/backend-url';
import { trustableHost } from '../../service/mcp/mcp-oauth-consent';

/**
 * The apps the user trusts to sign in to their own account from an address not every account may
 * use. Adding one asks first, since a sign-in through it can then reach the user's storage.
 * Rendered on the MCP page, signed in.
 */
@Component({
    selector: 'app-mcp-trusted-redirects',
    imports: [FormsModule, ButtonModule, ConfirmDialogModule, InputTextModule, MessageModule],
    // Its own: the page's confirm dialog would otherwise answer this confirmation too.
    providers: [ConfirmationService],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './mcp-trusted-redirects.component.html'
})
export class McpTrustedRedirectsComponent implements OnInit {

    readonly max = McpTrustedRedirectService.MAX_PER_USER;
    /** The server refuses a client token for changing the list, so a stolen one cannot widen it. */
    readonly canChange = !usesClientToken();

    uris: McpTrustedRedirectUri[] | null = null;
    loadFailed = false;
    draft = '';
    /** Why the draft was refused, shown under the field. */
    draftError: string | null = null;
    saving = false;

    private readonly destroyRef = inject(DestroyRef);

    constructor(private trusted: McpTrustedRedirectService,
                private confirmationService: ConfirmationService,
                private messageService: MessageService) {
    }

    get webHost(): string { return backendHostLabel(); }

    get full(): boolean { return (this.uris?.length ?? 0) >= this.max; }

    ngOnInit(): void {
        this.load();
    }

    load(): void {
        this.loadFailed = false;
        this.trusted.list()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: uris => this.uris = uris,
                error: () => this.loadFailed = true
            });
    }

    add(): void {
        const uri = this.draft.trim();
        const host = trustableHost(uri);
        if (!host) {
            this.draftError = "Enter the app's full https callback address, with a plain host name and no # part or user name.";
            return;
        }
        this.draftError = null;
        this.confirmationService.confirm({
            header: `Trust ${host}?`,
            message: `An app that sends you back to ${uri} will be able to ask for access to your storage, `
                + 'up to full access, which includes deleting. Add it only if you set up this app yourself. '
                + 'If someone sent you here or told you to add it, cancel.',
            acceptLabel: 'Trust',
            rejectLabel: 'Cancel',
            rejectButtonStyleClass: 'p-button-text',
            accept: () => this.save(uri)
        });
    }

    confirmRemove(entry: McpTrustedRedirectUri): void {
        this.confirmationService.confirm({
            header: `Stop trusting ${entry.host}?`,
            message: 'Apps you connected through it are disconnected now, and it can no longer sign in.',
            acceptLabel: 'Remove',
            rejectLabel: 'Cancel',
            rejectButtonStyleClass: 'p-button-text',
            accept: () => this.remove(entry)
        });
    }

    private save(uri: string): void {
        this.saving = true;
        this.trusted.add(uri)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: () => { this.saving = false; this.draft = ''; this.load(); },
                error: error => {
                    this.saving = false;
                    this.draftError = McpTrustedRedirectService.refusal(error);
                }
            });
    }

    private remove(entry: McpTrustedRedirectUri): void {
        this.trusted.remove(entry.id)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: () => this.load(),
                error: error => {
                    if (error?.status !== 404) {
                        this.messageService.add({ severity: 'error', summary: "Couldn't remove the address." });
                    }
                    this.load();
                }
            });
    }
}
