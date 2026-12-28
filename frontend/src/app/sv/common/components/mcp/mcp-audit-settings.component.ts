import { Component, DestroyRef, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MessageModule } from 'primeng/message';
import { ConfirmationService, MessageService } from 'primeng/api';
import { McpSettingsService } from '../../service/mcp/mcp-settings.service';
import { usesClientToken } from '../../../../service/client-token';
import { backendHostLabel } from '../../../../service/backend-url';

/** Whether the account's MCP tool calls are recorded (the server's `audit_log`). Rendered on the MCP
 *  access page, signed in. */
@Component({
    selector: 'app-mcp-audit-settings',
    imports: [FormsModule, RouterLink, ButtonModule, ConfirmDialogModule, ToggleSwitchModule, MessageModule],
    // Its own: the page's confirm dialog would otherwise answer this confirmation too.
    providers: [ConfirmationService],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './mcp-audit-settings.component.html'
})
export class McpAuditSettingsComponent implements OnInit {

    /** What the switch shows; null until the first answer. */
    enabled: boolean | null = null;
    loadFailed = false;
    saving = false;

    /** The server refuses a client token for switching the trail off, so a stolen one cannot silence it.
     *  Switching it back on is allowed from anywhere. */
    readonly canTurnOff = !usesClientToken();

    private readonly destroyRef = inject(DestroyRef);

    constructor(private settings: McpSettingsService,
                private confirmationService: ConfirmationService,
                private messageService: MessageService) {
    }

    get webHost(): string { return backendHostLabel(); }

    ngOnInit(): void {
        this.load();
    }

    load(): void {
        this.loadFailed = false;
        this.settings.get()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: settings => { this.enabled = settings.auditLogEnabled; },
                error: () => { this.loadFailed = true; }
            });
    }

    /** Switching on is harmless and immediate; switching off leaves calls unrecorded for good, so it
     *  asks. The switch has already moved by then (two-way bound), and Cancel moves it back. */
    toggle(enabled: boolean): void {
        if (enabled) {
            this.save(true);
            return;
        }
        this.confirmationService.confirm({
            header: 'Stop recording tool calls?',
            message: 'Calls your agents make while this is off are never recorded, and cannot be recovered later.',
            acceptLabel: 'Stop recording',
            rejectLabel: 'Cancel',
            rejectButtonStyleClass: 'p-button-text',
            accept: () => this.save(false),
            reject: () => { this.enabled = true; }
        });
    }

    private save(enabled: boolean): void {
        this.saving = true;
        this.settings.setAuditLog(enabled)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: settings => { this.enabled = settings.auditLogEnabled; this.saving = false; },
                error: () => {
                    this.enabled = !enabled;
                    this.saving = false;
                    this.messageService.add({ severity: 'error', summary: "Couldn't change the activity log setting." });
                }
            });
    }
}
