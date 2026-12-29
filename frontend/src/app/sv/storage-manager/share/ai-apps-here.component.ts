import { ChangeDetectionStrategy, Component, DestroyRef, EventEmitter, Input, OnChanges, Output, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { McpToken } from '../../common/service/dto/McpToken';
import { accessWithHistoryOf } from '../../common/service/mcp/mcp-file-permissions';
import { AiPlace, aiAppsHere, aiPlaceKind, scopeIsPlace } from './ai-place';

/** A row of the list, with what it offers. */
interface HereRow {
    token: McpToken;
    signsIn: boolean;
    level: string;
    reach: string;
    /** 'revoke' where this place is all it reaches; 'remove' where it reaches more; 'manage' via a place above. */
    action: 'revoke' | 'remove' | 'manage';
    scopeId?: string;
}

/** The AI apps panel's folded list of the user's keys and apps that reach the place, each revocable here. */
@Component({
    selector: 'app-ai-apps-here',
    imports: [DatePipe, ButtonModule],
    templateUrl: './ai-apps-here.component.html',
    styleUrls: ['./ai-apps-here.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
})
export class AiAppsHereComponent implements OnChanges {
    private readonly mcpTokens = inject(McpTokenService);
    private readonly destroyRef = inject(DestroyRef);

    @Input({ required: true }) place!: AiPlace;
    @Input() tokens: readonly McpToken[] = [];
    /** To the AI apps page, for a key that reaches the place from above. */
    @Output() manage = new EventEmitter<void>();

    /** Whether the list is unfolded. The panel keeps it, so it outlasts the created-key step. */
    @Input() open = false;
    @Output() openChange = new EventEmitter<boolean>();

    here: HereRow[] = [];
    confirmingId: string | null = null;
    busy = false;
    error: { tokenId: string; text: string } | null = null;

    get placeKind(): string { return aiPlaceKind(this.place); }

    ngOnChanges(): void {
        this.here = aiAppsHere(this.tokens, this.place).here.map(token => this.rowFor(token));
    }

    toggle(): void {
        this.open = !this.open;
        this.openChange.emit(this.open);
    }

    actionLabel(row: HereRow): string {
        if (row.action === 'remove') { return `Remove this ${this.placeKind}`; }
        return row.signsIn ? 'Disconnect' : 'Revoke';
    }

    /** Revokes the key or disconnects the app, or takes this place off one that reaches more. */
    apply(row: HereRow): void {
        if (this.busy) { return; }
        this.busy = true;
        const done$: Observable<unknown> = row.action === 'remove' && row.scopeId
            ? this.mcpTokens.removeScope(row.token.id, row.scopeId)
            : this.mcpTokens.revoke(row.token.id);
        done$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: () => {
                this.busy = false;
                this.confirmingId = null;
            },
            error: error => {
                this.busy = false;
                this.confirmingId = null;
                if (McpTokenService.placeRefusal(error) === 'LastTokenScope') {
                    row.action = 'revoke';
                    this.error = { tokenId: row.token.id, text: `“${this.place.name}” is the last place it reaches. `
                        + `${row.signsIn ? 'Disconnect' : 'Revoke'} it instead.` };
                } else {
                    this.error = { tokenId: row.token.id, text: 'That didn’t work. Try again.' };
                }
            },
        });
    }

    private rowFor(token: McpToken): HereRow {
        const scopes = token.scopes ?? [];
        const exact = scopes.find(scope => scopeIsPlace(scope, this.place));
        const others = scopes.length - (exact ? 1 : 0);
        const reach = exact
            ? (others ? `this ${this.placeKind} and ${others} more ${others === 1 ? 'place' : 'places'}` : `this ${this.placeKind}`)
            : 'a place above this one';
        const action: HereRow['action'] = scopes.length === 1 ? 'revoke' : exact?.id ? 'remove' : 'manage';
        return {
            token, signsIn: token.kind === 'OAUTH', level: accessWithHistoryOf(token), reach, action,
            ...(action === 'remove' ? { scopeId: exact!.id } : {}),
        };
    }
}
