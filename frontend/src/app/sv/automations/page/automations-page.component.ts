import { Component, DestroyRef, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { ServerFeatures } from '../../../service/server-config/server-features.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Observable, Subscription, forkJoin, catchError, of, map, distinctUntilChanged, skip, filter } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { InputTextModule } from 'primeng/inputtext';
import { SelectButtonModule } from 'primeng/selectbutton';
import { TooltipModule } from 'primeng/tooltip';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { DynamicDialogModule } from 'primeng/dynamicdialog';
import { provideDialogService } from '../../../service/app-dialog.service';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { McpToken, isAppToken, isOAuthConnection } from '../../common/service/dto/McpToken';
import { expiresInLabel } from '../../common/service/mcp/mcp-token-status';
import { plural } from '../../storage-manager/common/plural';
import { ApprovedAddress, Automation, AutomationCounts, AutomationFilter, intervalText } from '../automation';
import { AutomationApiService } from '../automation-api.service';
import { AutomationDialogService } from '../automation-dialog.service';
import { ago, folderText, inactive, isRunning, needsAttention, originOf, Origin, statusDetail, statusLabel, statusRank, statusSeverity } from '../automation-wording';
import { automationsBy, canText, listedUnderAppAccess, revokeConfirmation } from '../automation-tokens';

/** A table row, with sort values computed once per load. */
export interface AutomationRow {
    a: Automation;
    origin: Origin;
    rank: number;
    lastChecked: number;
}

/**
 * The Automations page. The server allows at most 25 automations per user, so it loads them all at once
 * and filters, searches, sorts and pages here.
 */
@Component({
    selector: 'app-automations-page',
    imports: [DatePipe, FormsModule, RouterLink, ButtonModule, TableModule, TagModule, InputTextModule,
        SelectButtonModule, TooltipModule, ProgressSpinnerModule, DynamicDialogModule],
    providers: [provideDialogService(), AutomationDialogService],
    templateUrl: './automations-page.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['../automations.scss', './automations-page.component.scss']
})
export class AutomationsPageComponent implements OnInit {

    loading = true;
    loadError = false;
    automations: Automation[] = [];
    counts: AutomationCounts = { all: 0, attention: 0, inactive: 0 };
    rows: AutomationRow[] = [];
    /** Built once per load: a new array on every change detection makes p-selectButton redraw. */
    filterOptions: { label: string; value: AutomationFilter }[] = [];
    /** Automations waiting for the user to approve their address. */
    pending: Automation[] = [];
    filter: AutomationFilter = 'all';
    query = '';

    appTokens: McpToken[] = [];
    tokensFailed = false;
    addresses: ApprovedAddress[] = [];
    addressesFailed = false;

    readonly intervalText = intervalText;
    readonly statusLabel = statusLabel;
    readonly isRunning = isRunning;
    readonly statusSeverity = statusSeverity;
    readonly canText = canText;
    readonly expiresIn = expiresInLabel;
    readonly plural = plural;
    readonly statusDetail = statusDetail;
    readonly ago = ago;

    private readonly destroyRef = inject(DestroyRef);
    private readonly server = inject(ServerFeatures);
    private loadSub?: Subscription;

    /** App access mints MCP tokens, so it goes with MCP; the automations themselves run on the web session. */
    get appAccessShown(): boolean { return this.server.shown('mcp'); }

    constructor(private api: AutomationApiService,
                private tokens: McpTokenService,
                private dialogs: AutomationDialogService) {
    }

    ngOnInit(): void {
        this.load();
        // App access appears when MCP turns on while the page is open: load its tokens then.
        this.server.changes$.pipe(map(() => this.appAccessShown), distinctUntilChanged(), skip(1), filter(shown => shown),
            takeUntilDestroyed(this.destroyRef)).subscribe(() => this.load());
    }

    load(): void {
        this.loading = true;
        this.loadError = false;
        // Cancel the previous load so a late reply can't overwrite newer data.
        this.loadSub?.unsubscribe();
        this.loadSub = forkJoin({
            page: this.api.list(),
            tokens: this.appAccessShown
                ? this.tokens.list().pipe(catchError(() => { this.tokensFailed = true; return of(null); }))
                : of(null),
            addresses: this.api.addresses().pipe(catchError(() => { this.addressesFailed = true; return of(null); })),
        }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: ({ page, tokens, addresses }) => {
                this.automations = page.items;
                this.counts = page.counts;
                this.pending = page.items.filter(a => a.status === 'pending_approval');
                this.filterOptions = [
                    { label: `All (${page.counts.all})`, value: 'all' },
                    { label: `Needs attention (${page.counts.attention})`, value: 'attention' },
                    { label: `Paused or off (${page.counts.inactive})`, value: 'inactive' },
                ];
                if (tokens) { this.tokensFailed = false; this.appTokens = tokens.filter(listedUnderAppAccess); }
                if (addresses) { this.addressesFailed = false; this.addresses = addresses.items; }
                this.loading = false;
                this.applyFilter();
            },
            error: () => { this.loading = false; this.loadError = true; }
        });
    }

    applyFilter(): void {
        const q = this.query.trim().toLowerCase();
        this.rows = this.automations
            .filter(a => this.filter === 'all' || (this.filter === 'attention' ? needsAttention(a.status) : inactive(a.status)))
            .filter(a => !q || a.name.toLowerCase().includes(q) || folderText(a).toLowerCase().includes(q))
            .map(a => ({ a, origin: originOf(a), rank: statusRank(a.status), lastChecked: Date.parse(a.lastCheckedAt ?? '') || 0 }));
    }

    /** Typed aliases for `let-` row variables, which PrimeNG types as `any`. */
    asRow(row: AutomationRow): AutomationRow { return row; }
    asToken(token: McpToken): McpToken { return token; }
    asAddress(address: ApprovedAddress): ApprovedAddress { return address; }

    tokenLine(token: McpToken): string {
        const used = token.lastUsedAt ? `signed in ${ago(token.lastUsedAt)}` : 'not used yet';
        const line = isOAuthConnection(token) ? used : `Token ending …${(token.tokenPrefix ?? '').slice(-4)} · ${used}`;
        return isAppToken(token) ? line : `${line} · also on AI apps`;
    }

    /** Banner wording: "you", "n8n" or the app's name. */
    setUpBy(a: Automation): string {
        if (a.kind === 'managed') return 'n8n';
        return !a.createdBy || a.createdBy.type === 'web' ? 'you' : a.createdBy.name || 'an app';
    }

    automationCount(token: McpToken): number {
        return automationsBy(token, this.automations).length;
    }

    usedBy(address: ApprovedAddress): string {
        if (!address.automations) return 'Nothing yet';
        const off = address.inactiveAutomations;
        return plural(address.automations, 'automation') + (off === address.automations ? ' (paused or off)'
            : off ? `, ${off} paused or off` : '');
    }

    create(): void {
        this.after(this.dialogs.openNew());
    }

    newAppToken(): void {
        this.after(this.dialogs.newAppToken());
    }

    review(a: Automation): void {
        this.after(this.dialogs.approve(a));
    }

    pause(a: Automation): void {
        this.after(this.api.pause(a.id), "The automation couldn't be paused");
    }

    resume(a: Automation): void {
        this.after(this.dialogs.resume(a), "The automation couldn't be turned on");
    }

    revoke(token: McpToken): void {
        const made = automationsBy(token, this.automations);
        this.dialogs.confirm(`Revoke ${token.name}?`, revokeConfirmation(token, made))
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => this.after(this.tokens.revoke(token.id), "The token couldn't be revoked"));
    }

    removeAddress(address: ApprovedAddress): void {
        // Only running automations stop: the rest send nothing already. Each keeps its own state for re-approval.
        const waiting = this.automations.filter(a => a.targetHost === address.host && isRunning(a.status));
        this.dialogs.confirm(`Remove ${address.host}?`, {
            message: waiting.length
                ? `Nothing more is sent there. ${waiting.length === 1 ? 'This automation waits' : 'These automations wait'} until you approve the address again:`
                : 'Nothing more is sent there.',
            list: waiting.map(a => a.name),
            note: "If you or an app use this address later, you'll need to approve it again.",
            acceptLabel: 'Remove address',
            danger: true,
        }).pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => this.after(this.api.removeAddress(address.id), "The address couldn't be removed"));
    }

    /** Runs `call`, then reloads. On failure, shows the error and reloads too. */
    private after(call: Observable<unknown>, header?: string): void {
        call.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            // Reload on complete, not on a value: a cancelled dialog completes without one.
            complete: () => this.load(),
            error: error => {
                if (header) this.dialogs.reportError(error, header);
                this.load();
            }
        });
    }
}
