import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { TooltipModule } from 'primeng/tooltip';
import { AccessLevel, ConnectionShare, invitationEmailLimited, invitationEmailLimitNote } from '../../service/dto/connection-share';
import { shortDateTime } from '../../common/compact-date';
import { LEVEL_OPTIONS } from '../../common/access-level';
import { shareScopeLabel } from '../../common/share-scope';
import { AllRowsCheckboxComponent, RowCheckboxComponent } from '../../../common/components/table-checkbox/table-checkbox.component';
import { ShareUploadsComponent } from './share-uploads.component';

export interface ShareRow extends ConnectionShare {
    /** Joined page-side; ConnectionShare carries only connectionId. */
    connectionName?: string;
    /** Set page-side on every row but the first of a connection's run. */
    dimConnection?: boolean;
}

@Component({
    selector: 'app-share-list',
    standalone: true,
    imports: [CommonModule, FormsModule, TableModule, ButtonModule, SelectModule, TooltipModule,
        RowCheckboxComponent, AllRowsCheckboxComponent, ShareUploadsComponent],
    templateUrl: './share-list.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./share-list.component.scss'],
})
export class ShareListComponent {

    @Input() shares: ShareRow[] = [];
    @Input() showConnection = false;
    @Input() showGranted = false;
    @Input() busyShareIds: ReadonlySet<string> = new Set<string>();

    isBusy(share: ShareRow): boolean {
        return this.busyShareIds.has(share.shareId);
    }
    @Input() highlightShareId: string | null = null;

    /** When set, the recipient renders as a control that emits personClicked. */
    @Input() personSelectable = false;

    @Output() personClicked = new EventEmitter<string>();

    /** When set, every row gets a checkbox and the header a select-all. */
    @Input() selectable = false;

    @Input() selection: ShareRow[] = [];

    @Output() selectionChange = new EventEmitter<ShareRow[]>();

    @Output() changePermission = new EventEmitter<{ share: ShareRow; permission: AccessLevel }>();
    @Output() revoke = new EventEmitter<ShareRow>();
    @Output() resend = new EventEmitter<ShareRow>();

    readonly levelOptions = LEVEL_OPTIONS;

    readonly scopeLabel = shareScopeLabel;

    /** Types the row template's context, which PrimeNG leaves as `any`. */
    asRow(share: ShareRow): ShareRow {
        return share;
    }

    /** ngModel's setDisabledState wins over the dropdown's `disabled` input when a row is built,
     *  so a row re-rendered while it is busy comes back with a usable dropdown. */
    onLevelChange(share: ShareRow, permission: AccessLevel): void {
        if (this.isBusy(share)) return;
        this.changePermission.emit({ share, permission });
    }

    /** SENT is the only status meaning an email arrived. PENDING also covers a recipient who
     *  declined, which owners are never told about, so this says only what is known. */
    notifyLabel(share: ShareRow): string {
        switch (share.notifyStatus) {
            case 'SENT': return 'Notified';
            case 'FAILED': return 'Email failed';
            case 'SKIPPED': return 'Not announced';
            default: return 'Not notified yet';
        }
    }

    /**
     * Every invitation not yet accepted: the person may have missed the email, or declined by
     * mistake, and the server re-offers a declined one on resend. Offered the same whatever the
     * status, which never says whether they declined. Shown but disabled while a limit stops the
     * email, so the owner sees why.
     */
    canResend(share: ShareRow): boolean {
        return !share.acceptedAt;
    }

    /** Upload only rows, on a server that reports uploads (it sends `lastUploadAt`, null before any). */
    showsUploads(share: ShareRow): boolean {
        return share.permission === 'WRITE_ONLY' && share.lastUploadAt !== undefined;
    }

    resendLimited(share: ShareRow): boolean {
        return invitationEmailLimited(share);
    }

    emailLimitNote(share: ShareRow): string | null {
        return invitationEmailLimitNote(share, shortDateTime);
    }
}
