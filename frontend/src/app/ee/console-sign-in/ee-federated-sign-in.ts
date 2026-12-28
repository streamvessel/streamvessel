import { Inject, Injectable } from '@angular/core';
import { CONSOLE_SIGN_IN_ATTEMPT } from '../../service/console-sign-in';
import type { FederatedSignIn } from '../../service/federated-sign-in';
import { BrandingService } from '../../service/server-config/branding.service';
import {
    CONSOLE_SIGN_IN_START,
    ConsoleSignInAttempt,
    LEAVE_FOR_CONSOLE,
} from './console-sign-in';

/**
 * "Sign in again" for a federated connection whose provider sign-in expired (`FederatedSignInRequired`).
 * It starts the same sign-in the console sign-in page does (`CONSOLE_SIGN_IN_START`).
 * Where there is no start (a packaged app), it goes to the provider's console (the
 * branding's Back to console address), where the user signs in and opens the bucket again. Where
 * neither is known there is nowhere to send the user, and no button is offered: the message says
 * what to do instead.
 *
 * The app's own sign-in page is never the way: the user still has a Stream Vessel session, so its
 * guard would send them straight back.
 */
@Injectable()
export class EeFederatedSignIn implements FederatedSignIn {

    constructor(@Inject(CONSOLE_SIGN_IN_START) private start: () => string | null,
                @Inject(CONSOLE_SIGN_IN_ATTEMPT) private attempt: ConsoleSignInAttempt,
                @Inject(LEAVE_FOR_CONSOLE) private leaveFor: (url: string) => void,
                private branding: BrandingService) {
    }

    /** Whether Sign in again has somewhere to go. Read per use: the branding arrives after startup. */
    get available(): boolean {
        return !!(this.start() ?? this.consoleUrl);
    }

    signIn(): void {
        const start = this.start();
        if (start) {
            // Recorded as the console page records it, so a return without a session reads as failed there.
            this.attempt.started();
            this.leaveFor(start);
            return;
        }
        const consoleUrl = this.consoleUrl;
        if (consoleUrl) {
            this.leaveFor(consoleUrl);
        }
    }

    private get consoleUrl(): string | null {
        return this.branding.branding?.consoleUrl ?? null;
    }
}
