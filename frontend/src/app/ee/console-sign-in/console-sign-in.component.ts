import { Component, Inject, Input, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { SignInMode } from '../../service/server-config/server-config';
import { Branding } from '../../service/server-config/branding';
import { CONSOLE_NOT_CONFIRMED, CONSOLE_SIGN_IN_ATTEMPT } from '../../service/console-sign-in';
import type { ConsoleSignInInputs } from '../../extension-points/console-sign-in-page';
import { CONSOLE_SIGN_IN_START, ConsoleSignInAttempt, LEAVE_FOR_CONSOLE } from './console-sign-in';

/**
 * The sign-in page of a provider's dedicated install, which has no Stream Vessel sign-in of its
 * own: its users come from the provider's console.
 *
 * - `console-session`: the console signs the user in (`CONSOLE_SIGN_IN_START`). The
 *   page goes there once; a return here without a session shows that it failed, with the server's
 *   reason when it gave one, never a second redirect. A packaged app has no start, and the page
 *   says that signing in is not available.
 * - `none`: nobody can sign in here; the page says so.
 *
 * Both lead back to the console when the provider gave its address. Nothing here navigates inside
 * the app, so the guards that sent the user here cannot send them round again.
 */
@Component({
    selector: 'app-console-sign-in',
    imports: [ButtonModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './console-sign-in.component.html',
})
export class ConsoleSignInComponent implements OnInit, ConsoleSignInInputs {

    @Input({ required: true }) mode!: SignInMode;
    @Input() branding: Branding | null = null;
    /** The server sent a failed sign-in back here (`?error=sign_in_failed`). */
    @Input() failed = false;
    /** Why the server refused the console sign-in (`signInError`), when it said. */
    @Input() refusal: string | null = null;

    /** The console sign-in's start, when there is one. */
    startUrl: string | null = null;
    /** A sign-in that came back here without a session, or was refused: say so, start nothing. */
    didNotComplete = false;
    /** Leaving for the console's sign-in. */
    leaving = false;

    constructor(@Inject(CONSOLE_SIGN_IN_START) private start: () => string | null,
                @Inject(CONSOLE_SIGN_IN_ATTEMPT) private attempt: ConsoleSignInAttempt,
                @Inject(LEAVE_FOR_CONSOLE) private leaveFor: (url: string) => void) {
    }

    get provider(): string {
        return this.branding?.name ?? 'your storage provider';
    }

    /** "the Acme Cloud console", or "your storage provider's console" when the install gave no name. */
    /** "Acme Cloud", or "Your storage provider" when the install gave no name: starts a sentence. */
    get providerSentenceStart(): string {
        return this.branding?.name ?? 'Your storage provider';
    }

    get console(): string {
        return this.branding?.name ? `the ${this.branding.name} console` : 'your storage provider\'s console';
    }

    get consoleUrl(): string | null {
        return this.branding?.consoleUrl ?? null;
    }

    /** What to do about a refused sign-in, in the user's words; null when the server gave no known reason. */
    get refusalAdvice(): string | null {
        switch (this.refusal) {
            case 'SignInExpired':
                return 'The sign-in took too long, or started in another tab. Try again.';
            case 'TooManyAttempts':
                return 'Too many attempts. Please wait a minute, then try again.';
            case 'ConsoleSessionRefused':
                return `Your session in ${this.console} has ended. Sign in there again.`;
            case 'NotAConsoleSession':
                return `Sign in to ${this.console} with your own access key, then try again.`;
            case 'NotAConsoleUser':
                return 'This account can\'t use Stream Vessel. Sign in to the console as a user.';
            case 'FederatedAccessRevoked':
                return `Your account has no access to storage. Ask ${this.provider}'s administrator.`;
            case 'ProviderUnavailable':
                return `${this.providerSentenceStart} didn't answer. Try again in a moment.`;
            case CONSOLE_NOT_CONFIRMED:
                return `Stream Vessel couldn't confirm who is signed in to ${this.console}. Sign in there, then try again.`;
            case 'WrongOrigin':
            case 'BadPickupRequest':
                return `The console's sign-in page isn't set up correctly. Ask ${this.provider} for help.`;
            default:
                return null;
        }
    }

    ngOnInit(): void {
        if (this.mode !== 'console-session') {
            return;
        }
        this.startUrl = this.start();
        if (!this.startUrl) {
            return;
        }
        if (this.failed || !this.attempt.mayStart()) {
            this.didNotComplete = true;
            return;
        }
        // Where the tab keeps no record of it, nothing would stop the next visit from leaving
        // again: the page shows its button instead, and a press is the user's own choice.
        if (this.attempt.started()) {
            this.leave();
        }
    }

    /** The button, first time or after a failure: a press always goes. */
    signIn(): void {
        if (!this.startUrl || this.leaving) {
            return;
        }
        this.attempt.started();
        this.didNotComplete = false;
        this.leave();
    }

    private leave(): void {
        this.leaving = true;
        this.leaveFor(this.startUrl!);
    }
}
