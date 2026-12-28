import { Injectable } from '@angular/core';
import { MessageService } from "primeng/api";
import { NEVER, Observable, throwError } from "rxjs";
import { HostGrantDeniedError } from "./client-token";
import { isUserFacing } from "./user-facing-error";

/**
 * A failure with something the user can do about it, or null for everything else.
 *
 * Two kinds reach here: the host grant, which is phrased at this end because the error
 * carries a host and not a sentence, and anything a connector has already marked as
 * user-facing. The second is a marker rather than a list of classes so this eager module
 * stays free of connector imports — see user-facing-error.ts.
 */
export function permissionMessage(error: any): string | null {
    if (error instanceof HostGrantDeniedError) {
        return `Allow access to ${error.host} and try again.`;
    }
    return isUserFacing(error) ? error.message : null;
}

/** `error.error.message` is the HttpErrorResponse shape; `error.message` a plain Error. */
export function summarizeError(error: any, header: string): string {
    const permission = permissionMessage(error);
    if (permission) {
        return permission;
    }
    const detail = error?.error?.message ?? error?.message;
    return detail ? `${header}: ${detail}` : header;
}

@Injectable({
    providedIn: 'root'
})
export class AppMessagesService {

    constructor(private messageService: MessageService) {
    }

    showError(error: any, errorMessage: string): Observable<never> {
        console.log(error, errorMessage);
        this.messageService.add({ severity: 'error', summary: summarizeError(error, errorMessage) });
        return NEVER;
    }

    showErrorAndThrow(error: any, errorMessage: string): Observable<never> {
        this.messageService.add({ severity: 'error', summary: summarizeError(error, errorMessage) });
        return throwError(() => error);
    }

    showSuccess(message: string) {
        this.messageService.add({ severity: 'success', summary: message, life: 3000 });
    }

    showWarn(message: string, life = 4000) {
        this.messageService.add({ severity: 'warn', summary: message, life });
    }

    showInfo(message: string) {
        this.messageService.add({ severity: 'info', summary: message, life: 4000 });
    }
}
