import { Injectable, Type, inject } from '@angular/core';
import { Observable, EMPTY, catchError, map, of, switchMap, take, tap, throwError } from 'rxjs';
import { MessageService } from 'primeng/api';
import { DialogService, DynamicDialogRef } from 'primeng/dynamicdialog';
import { AppMessagesService } from '../../service/app-messages.service';
import { ActionOverlayService } from '../storage-manager/file-actions/action-overlay.service';
import { CreatedMcpToken } from '../common/service/dto/CreatedMcpToken';
import { Automation, errorCodeOf } from './automation';
import { AutomationApiService } from './automation-api.service';
import { automationErrorText } from './automation-errors';
import { folderText } from './automation-wording';
import { AutomationFormComponent, AutomationFormResult, AutomationPlace } from './automation-form.component';
import { AutomationConfirmComponent, AutomationConfirmData } from './dialogs/automation-confirm.component';
import { AutomationSecretComponent, AutomationSecretData } from './dialogs/automation-secret.component';
import { AutomationOwnSecretComponent } from './dialogs/automation-own-secret.component';
import { ApproveAddressComponent, ApproveOutcome } from './dialogs/approve-address.component';
import { AppTokenDialogComponent } from './dialogs/app-token-dialog.component';
import { TokenCreatedComponent } from './dialogs/token-created.component';

const WIDE = 'min(44rem, 95vw)';
const NARROW = 'min(32rem, 95vw)';

/**
 * Opens the automation dialogs. Each method emits the result, or completes without a value
 * when the user cancels, so callers reload only after a change.
 */
@Injectable()
export class AutomationDialogService {

    private readonly overlay = inject(ActionOverlayService, { optional: true });

    constructor(private dialogs: DialogService,
                private api: AutomationApiService,
                private messages: AppMessagesService,
                private toasts: MessageService) {
    }

    /** New automation, optionally on a given folder. Shows the generated secret afterwards. */
    openNew(place?: AutomationPlace): Observable<AutomationFormResult> {
        return this.open<AutomationFormResult>(AutomationFormComponent, 'New automation', WIDE, { place }, false).pipe(
            switchMap(result => {
                const created = result.created!;
                this.messages.showSuccess(`Automation “${created.automation.name}” created`);
                return created.secret
                    ? this.showValue(`Signing secret for “${created.automation.name}”`,
                        { value: created.secret, kind: 'secret', justCreated: true }).pipe(map(() => result))
                    : of(result);
            }));
    }

    openEdit(automation: Automation): Observable<Automation> {
        return this.open<AutomationFormResult>(AutomationFormComponent, `Edit “${automation.name}”`, WIDE,
            { automation }, false).pipe(
            map(result => result.updated!),
            tap(() => this.messages.showSuccess('Automation saved')));
    }

    approve(automation: Automation): Observable<ApproveOutcome> {
        // Not closable by Escape or X, so a request in flight still reports back. "Decide later" closes it.
        return this.open<ApproveOutcome>(ApproveAddressComponent, 'Approve this address?', WIDE, { automation }, false).pipe(
            tap(outcome => this.messages.showSuccess(outcome === 'approved'
                ? `${automation.targetHost} approved` : `Automation “${automation.name}” deleted`)));
    }

    /**
     * Turns an automation on. If its address was removed, the server refuses (AddressNotApproved),
     * so this asks the user to approve it first. Emits the updated automation, or null if the
     * user deleted it instead.
     */
    resume(automation: Automation): Observable<Automation | null> {
        return this.api.resume(automation.id).pipe(catchError(error => errorCodeOf(error) !== 'AddressNotApproved'
            ? throwError(() => error)
            : this.approve(automation).pipe(switchMap(outcome =>
                outcome === 'approved' ? this.api.resume(automation.id) : of(null)))));
    }

    delete(automation: Automation): Observable<void> {
        return this.confirm(`Delete “${automation.name}”?`, {
            message: `StreamVessel stops checking ${folderText(automation)} and sends nothing more to `
                + `${automation.targetHost}. Your files stay as they are. You can't undo this.`
                + (automation.kind === 'managed' ? ' n8n sets it up again the next time the workflow is turned on.' : ''),
            acceptLabel: 'Delete automation', danger: true,
        }).pipe(switchMap(() => this.api.delete(automation.id).pipe(this.reportErrors("The automation couldn't be deleted"))),
            tap(() => this.messages.showSuccess(`Automation “${automation.name}” deleted`)));
    }

    showSecret(automation: Automation): Observable<void> {
        return this.api.revealSecret(automation.id).pipe(
            this.reportErrors("The secret couldn't be shown"),
            switchMap(response => this.showValue(`Signing secret for “${automation.name}”`,
                { value: response.secret, kind: 'secret' })));
    }

    rotateSecret(automation: Automation): Observable<void> {
        return this.confirm('Get a new signing secret?', {
            message: "We'll show you a new secret now. For the next 24 hours, both the old and the new secret work, "
                + 'so you have time to put the new one in your app. After that, only the new one works.',
            acceptLabel: 'Rotate secret',
        }).pipe(
            switchMap(() => this.api.rotateSecret(automation.id).pipe(this.reportErrors("The secret couldn't be rotated"))),
            switchMap(response => this.showValue(`New signing secret for “${automation.name}”`,
                { value: response.secret, kind: 'secret', previousValidUntil: response.previousSecretValidUntil })));
    }

    useOwnSecret(automation: Automation): Observable<void> {
        return this.open<boolean>(AutomationOwnSecretComponent, 'Use your own signing secret', NARROW, { id: automation.id })
            .pipe(map(() => undefined), tap(() => this.messages.showSuccess('Signing secret replaced')));
    }

    showHeader(automation: Automation): Observable<void> {
        return this.api.revealHeader(automation.id).pipe(
            this.reportErrors("The header couldn't be shown"),
            switchMap(header => this.showValue(`Extra header for “${automation.name}”`,
                { value: `${header.name}: ${header.value}`, kind: 'header' })));
    }

    /** New app token, then shows it once. */
    newAppToken(): Observable<CreatedMcpToken> {
        return this.open<CreatedMcpToken>(AppTokenDialogComponent, 'New token for an app', WIDE, undefined, false).pipe(
            switchMap(created => this.open<void>(TokenCreatedComponent, 'Token created', WIDE, created, false, true)
                .pipe(map(() => created))));
    }

    confirm(header: string, data: AutomationConfirmData): Observable<void> {
        return this.open<boolean>(AutomationConfirmComponent, header, NARROW, data).pipe(
            switchMap(accepted => accepted ? of(undefined) : EMPTY));
    }

    private showValue(header: string, data: AutomationSecretData): Observable<void> {
        return this.open<void>(AutomationSecretComponent, header, NARROW, data, true, true);
    }

    /** Emits the dialog's result, or nothing if it closed without one (unless `always`). */
    private open<T>(component: Type<unknown>, header: string, width: string, data: unknown,
                    dismissable = true, always = false): Observable<T> {
        const ref: DynamicDialogRef | null = this.dialogs.open(component, {
            header, width, data, modal: true, baseZIndex: 10000,
            // Forms and one-time secrets must not close on a stray click or Escape.
            closable: dismissable, closeOnEscape: dismissable, dismissableMask: false,
        });
        // PrimeNG returns null while a dialog of this type is still tearing down.
        if (!ref) return EMPTY;
        this.overlay?.markOpen();
        return ref.onClose.pipe(
            take(1),
            tap(() => this.overlay?.markClosed()),
            switchMap((result: T) => always || (result !== undefined && result !== null && result !== false as unknown)
                ? of(result) : EMPTY));
    }

    reportError(error: unknown, header: string): void {
        this.toasts.add({ severity: 'error', summary: automationErrorText(error, header), life: 6000 });
    }

    private reportErrors<T>(header: string) {
        return catchError<T, Observable<never>>(error => {
            this.reportError(error, header);
            return EMPTY;
        });
    }
}
