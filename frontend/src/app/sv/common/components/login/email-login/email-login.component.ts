import { Component, Input, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { ButtonModule } from 'primeng/button';
import { RippleModule } from 'primeng/ripple';
import { InputTextModule } from 'primeng/inputtext';
import { InputOtpModule } from 'primeng/inputotp';
import { OtpLoginService } from '../../../../../service/otp-login.service';
import { HostGrantDeniedError, usesClientToken } from '../../../../../service/client-token';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from '../../../../../route-constants';
import { backendErrorCode, SIGN_UP_CLOSED, SIGN_UP_CLOSED_MESSAGE } from '../../../../../service/backend-error-code';
import { AuthService } from '../../../../../service/auth.service';
import type { LoginSource } from '../../../../../service/login-source';

const RESEND_COOLDOWN_SECONDS = 60;
const MAX_RESENDS = 3;

/**
 * Passwordless email login, rendered inside the /login card.
 *
 * Two steps on one route, because the user should type the code into the page they
 * started from. A separate route would have had to carry the address in the URL,
 * putting it into browser history and the static host's access log.
 */
@Component({
    selector: 'app-email-login',
    // FormsModule is NOT redundant next to ReactiveFormsModule. `(ngSubmit)` is an
    // output of NgForm, and NgForm is declared and exported by FormsModule alone
    // (forms.mjs:7292); ReactiveFormsModule exports only the formControl/formGroup
    // directives (:7338). Without it, `(ngSubmit)` on a bare <form> binds a listener
    // for an event nothing ever dispatches, and the submit button falls through to a
    // native GET submit that reloads the SPA. Karma would not catch it — the specs
    // call submitEmail() directly.
    imports: [ReactiveFormsModule, FormsModule, ButtonModule, RippleModule, InputTextModule, InputOtpModule],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './email-login.component.html'
})
export class EmailLoginComponent implements OnDestroy {

    /** Hidden when nothing renders above this card, e.g. the packaged login's provider buttons. */
    @Input() showDivider = true;

    /** Which prompt led here — forwarded to the `login` event once verification succeeds. */
    @Input() source: LoginSource = 'direct';

    readonly maxResends = MAX_RESENDS;

    readonly emailControl = new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.email, Validators.maxLength(255)]
    });

    readonly codeControl = new FormControl('', { nonNullable: true });

    step: 'email' | 'code' = 'email';
    submittedEmail = '';
    submitting = false;
    addressError = '';
    sendError = '';
    codeError = '';
    resendsUsed = 0;
    cooldownSeconds = 0;

    private cooldownTimer?: ReturnType<typeof setInterval>;

    constructor(private otp: OtpLoginService, private router: Router, private authService: AuthService) {
    }

    ngOnDestroy(): void {
        this.stopCooldown();
    }

    submitEmail(): void {
        if (this.submitting) {
            return;
        }
        if (this.emailControl.invalid) {
            // Angular stamps `novalidate` on every form (ɵNgNoValidate), so the browser
            // shows nothing here. Without this branch the button is simply inert.
            this.emailControl.markAsTouched();
            this.clearErrors();
            this.addressError = 'Enter a valid email address.';
            return;
        }
        // Capture once. The input stays editable while the request is in flight, so
        // re-reading it in the callback could record an address different from the one
        // actually mailed — after which every verifyCode would 401 forever.
        const email = this.emailControl.value;
        this.send(email, true, () => {
            this.submittedEmail = email;
            this.step = 'code';
        });
    }

    submitCode(): void {
        if (this.submitting || this.codeControl.value.length < 6) {
            return;
        }
        this.submitting = true;
        this.clearErrors();

        this.otp.verifyCode(this.submittedEmail, this.codeControl.value, this.source).subscribe({
            next: () => {
                this.submitting = false;
                this.stopCooldown();
                if (!usesClientToken()) {
                    // The bar reads a cached answer on web; tell it rather than let it stale.
                    this.authService.sessionChanged(true);
                }
                void this.router.navigate([AFTER_LOGIN_AND_REGISTRATION_PATH]);
            },
            error: (error: HttpErrorResponse) => {
                this.submitting = false;
                if (backendErrorCode(error.error) === SIGN_UP_CLOSED) {
                    this.sendError = SIGN_UP_CLOSED_MESSAGE;
                    return;
                }
                if (error.status !== 401) {
                    // Not a credential signal — 403 (CSRF token rotated or missing),
                    // 404 (endpoints not deployed), 5xx, or offline. Blaming the code
                    // here sends the user round a request-a-new-one loop forever.
                    this.sendError = 'Something went wrong. Please try again.';
                    return;
                }
                // One message for every 401 cause: wrong code, expired challenge,
                // exhausted attempts, daily cap, concurrently-consumed challenge. That
                // uniformity is a security property; do not try to unpick it.
                this.codeError = 'That code didn\'t work. Request a new one.';
                this.codeControl.setValue('');
            }
        });
    }

    /**
     * The backend reports nothing about its own limits — a throttled resend still
     * returns 202 — so the cooldown and the cap are entirely client-side. The cap
     * mirrors the server's three-per-challenge budget.
     */
    resend(): void {
        if (this.cooldownSeconds > 0 || this.resendsUsed >= MAX_RESENDS || this.submitting) {
            return;
        }
        // Count only resends the server accepted, so three failed sends cannot exhaust
        // a budget the server never spent.
        this.send(this.submittedEmail, false, () => this.resendsUsed++);
    }

    /**
     * Back to the address step. Resets the resend counter too — a new address gets a
     * new challenge, so the server's per-challenge budget resets with it.
     */
    restart(): void {
        this.step = 'email';
        this.codeControl.setValue('');
        this.submittedEmail = '';
        this.clearErrors();
        this.resendsUsed = 0;
        this.stopCooldown();
    }

    /**
     * One message on screen at a time. Leaving a stale one behind produces
     * contradictions like "That code didn't work. Request a new one." sitting under a
     * code that was just re-sent successfully.
     */
    private clearErrors(): void {
        this.addressError = '';
        this.sendError = '';
        this.codeError = '';
    }

    private send(email: string, isFirstSend: boolean, onSent: () => void): void {
        this.submitting = true;
        this.clearErrors();

        this.otp.request(email).subscribe({
            next: () => {
                this.submitting = false;
                onSent();
                this.startCooldown();
            },
            error: (error: unknown) => {
                this.submitting = false;
                if (error instanceof HostGrantDeniedError) {
                    // The request never left the extension, so there is no status to read.
                    this.sendError = `Allow access to ${error.host} to sign in.`;
                    return;
                }
                const status = (error as HttpErrorResponse)?.status;
                if (status === 400 && isFirstSend) {
                    this.addressError = 'Enter a valid email address.';
                    return;
                }
                // Not an account signal — a 403 (missing CSRF token), a 404 (endpoints
                // not deployed), a 5xx or a dropped connection. Advancing to the code
                // step here would leave the user waiting for an email that was never
                // sent, with nothing surfaced. Non-enumeration is untouched: this
                // message is identical for every address.
                this.sendError = 'Something went wrong. Please try again.';
            }
        });
    }

    private startCooldown(): void {
        this.stopCooldown();
        this.cooldownSeconds = RESEND_COOLDOWN_SECONDS;
        this.cooldownTimer = setInterval(() => {
            this.cooldownSeconds--;
            if (this.cooldownSeconds <= 0) {
                this.stopCooldown();
            }
        }, 1000);
    }

    private stopCooldown(): void {
        if (this.cooldownTimer) {
            clearInterval(this.cooldownTimer);
            this.cooldownTimer = undefined;
        }
        this.cooldownSeconds = 0;
    }
}
