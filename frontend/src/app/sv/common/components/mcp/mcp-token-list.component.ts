import { TokenAutomationsComponent } from '../../../automations/token-automations.component';
import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe, LowerCasePipe } from '@angular/common';
import { TagModule } from 'primeng/tag';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { McpFilePermissionChipsComponent } from './mcp-file-permission-chips.component';
import { isOAuthConnection, McpToken, McpTokenScope } from '../../service/dto/McpToken';
import { tokenScopeLabel } from '../../service/mcp/mcp-token-scope';
import { expiresInLabel, isExpiringSoon, tokenStatus, McpTokenStatus } from '../../service/mcp/mcp-token-status';

/**
 * The AI apps page's one list of keys (tokens the user minted) and apps that sign in (OAuth
 * connections). Where each reaches leads the row; the prefix, created date and automations are
 * in its details, since they are what a user needs only to tell two keys apart.
 */
@Component({
    selector: 'app-mcp-token-list',
    imports: [TokenAutomationsComponent, McpFilePermissionChipsComponent, TagModule, ButtonModule, TooltipModule, DatePipe, LowerCasePipe],
    templateUrl: './mcp-token-list.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./mcp-token-list.component.scss']
})
export class McpTokenListComponent {

    @Input() tokens: McpToken[] = [];
    @Input() loading = false;
    @Input() loadFailed = false;
    @Input() highlightTokenId: string | null = null;
    /** Connection names by id; null until they are loaded, or when they could not be. */
    @Input() connectionNames: Record<string, string> | null = null;
    /** Automations set up per token id; null hides the line (automations off). */
    @Input() automationCounts: Record<string, number> | null = null;
    /** Whether a place with a bucket can be opened in the explorer from here. */
    @Input() placesOpen = false;
    /** What the empty list says; empty hides it. */
    @Input() emptyText = 'No keys or apps yet. A key is for apps like Claude Code, Codex and Cursor; '
        + 'ChatGPT and Claude sign in instead and need none.';
    @Output() revoke = new EventEmitter<string>();
    @Output() openPlace = new EventEmitter<McpTokenScope>();

    private readonly expanded = new Set<string>();

    status(token: McpToken): McpTokenStatus { return tokenStatus(token); }
    expiringSoon(token: McpToken): boolean { return isExpiringSoon(token); }
    isApp(token: McpToken): boolean { return isOAuthConnection(token); }

    canOpen(place: McpTokenScope, token: McpToken): boolean {
        return this.placesOpen && !!place.bucket && this.status(token) === 'ACTIVE';
    }

    isExpanded(token: McpToken): boolean { return this.expanded.has(token.id); }

    toggle(token: McpToken): void {
        if (!this.expanded.delete(token.id)) this.expanded.add(token.id);
    }

    readonly expiresInLabel = expiresInLabel;
    readonly reachLabel = tokenScopeLabel;
}
