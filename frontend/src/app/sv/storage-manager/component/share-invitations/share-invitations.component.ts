import { Component, EventEmitter, inject, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { TagModule } from 'primeng/tag';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ConfirmationService } from 'primeng/api';
import { AccessLevel, PendingInvitation } from '../../service/dto/connection-share';
import { shareScopeLabel } from '../../common/share-scope';
import { accessSeverity, levelLabel, TagSeverity } from '../../common/access-level';

/** The block of invitations waiting for the signed-in user's answer, above the connections
 *  screen's own tabs. Presentation only — the host owns the accept/decline calls and the
 *  refresh they trigger. */
@Component({
    selector: 'app-share-invitations',
    standalone: true,
    imports: [CommonModule, ButtonModule, TooltipModule, TagModule, ConfirmDialogModule],
    providers: [ConfirmationService],
    templateUrl: './share-invitations.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./share-invitations.component.scss'],
})
export class ShareInvitationsComponent {

    @Input() invitations: PendingInvitation[] = [];

    @Output() accepted = new EventEmitter<string>();
    @Output() declined = new EventEmitter<string>();

    private readonly confirmationService = inject(ConfirmationService);

    readonly severity = accessSeverity;

    trackByConnectionId(_index: number, invitation: PendingInvitation): string {
        return invitation.connectionId;
    }

    /** One folder names itself; several collapse to a count, matching the connections list. */
    scopeLabel(invitation: PendingInvitation): string {
        const scopes = invitation.scopes ?? [];
        if (scopes.length > 1) return `${scopes.length} folders`;
        return scopes[0] ? shareScopeLabel(scopes[0], invitation.connector) : 'Whole connection';
    }

    /** The full scope for the tooltip, since the label alone collapses past one folder. */
    scopeTooltip(invitation: PendingInvitation): string {
        return (invitation.scopes ?? []).map(scope => shareScopeLabel(scope, invitation.connector)).join(' · ');
    }

    accessLabel(invitation: PendingInvitation): string {
        return this.mixedLevels(invitation) ? 'Mixed' : levelLabel(this.level(invitation));
    }

    accessLabelSeverity(invitation: PendingInvitation): TagSeverity {
        return this.mixedLevels(invitation) ? 'secondary' : this.severity(this.level(invitation));
    }

    accept(invitation: PendingInvitation): void {
        this.accepted.emit(invitation.connectionId);
    }

    /** Cannot be undone from this side, and nothing anywhere tells the owner it happened —
     *  the confirmation must not read as though it does. */
    decline(invitation: PendingInvitation): void {
        this.confirmationService.confirm({
            header: 'Decline invitation',
            message: `You will not see ${invitation.connectionName} again unless `
                + `${invitation.ownerEmail} shares it with you again.`,
            icon: 'pi pi-exclamation-triangle',
            accept: () => this.declined.emit(invitation.connectionId),
        });
    }

    private level(invitation: PendingInvitation): AccessLevel {
        return invitation.scopes?.[0]?.permission ?? 'READ';
    }

    private mixedLevels(invitation: PendingInvitation): boolean {
        return new Set((invitation.scopes ?? []).map(s => s.permission)).size > 1;
    }
}
