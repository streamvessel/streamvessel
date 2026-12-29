import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { Location } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { RippleModule } from 'primeng/ripple';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { OtpLoginService } from '../../../../../service/otp-login.service';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from '../../../../../route-constants';
import { backendErrorCode, SIGN_UP_CLOSED, SIGN_UP_CLOSED_MESSAGE } from '../../../../../service/backend-error-code';
import { AuthService } from '../../../../../service/auth.service';

/**
 * Landing route for the emailed sign-in link:
 *
 *     {app.front-end.base-url}/login/verify#token=<url-encoded-token>
 *
 * A real path with the token in the fragment. Fragments are never transmitted, so the
 * token stays out of the static host's access logs and out of `Referer`. Read it from
 * `fragment` — never `queryParams`.
 */
@Component({
    selector: 'app-login-verify',
    imports: [ButtonModule, RippleModule, ProgressSpinnerModule, RouterLink],
    changeDetection: ChangeDetectionStrategy.Eager,
    templateUrl: './login-verify.component.html'
})
export class LoginVerifyComponent implements OnInit {

    verifying = true;
    failed = false;
    /** The link worked, but this server creates no account for its address. */
    signUpClosed = false;
    readonly signUpClosedMessage = SIGN_UP_CLOSED_MESSAGE;

    constructor(
        private route: ActivatedRoute,
        private router: Router,
        private location: Location,
        private otp: OtpLoginService,
        private authService: AuthService
    ) {
    }

    ngOnInit(): void {
        const token = this.readToken(this.route.snapshot.fragment);

        // Strip before the request, not after. The issue only asks for stripping once
        // verification completes, but doing it on read means a slow or failed request
        // never leaves the credential in the address bar or in session history.
        //
        // Known and accepted: Location.replaceState bypasses the router, so
        // route.snapshot.fragment still holds the token in memory for the life of the
        // page. Clearing that too would mean a nested router.navigate inside ngOnInit,
        // which is not worth it for a value that is never transmitted nor persisted.
        this.location.replaceState('/login/verify');

        if (!token) {
            this.fail();
            return;
        }

        this.otp.verifyLink(token, this.authService.peekLoginSource()).subscribe({
            next: () => {
                this.authService.sessionChanged(true);
                void this.router.navigate([AFTER_LOGIN_AND_REGISTRATION_PATH]);
            },
            error: (error: HttpErrorResponse) => {
                this.signUpClosed = backendErrorCode(error.error) === SIGN_UP_CLOSED;
                this.fail();
            }
        });
    }

    /**
     * Hand-parsed, and deliberately NOT decoded again.
     *
     * Angular's UrlSerializer already percent-decodes the fragment before a component
     * sees it (`parseFragment()` → `decodeURIComponent`, router.mjs:608), so a second
     * decodeURIComponent here would be a no-op on a well-formed base64url token and a
     * thrown URIError on a link a mail rewriter mangled — turning the designed
     * "no longer valid" screen into a blank one.
     *
     * URLSearchParams is also wrong for the job: it applies form-encoding rules and
     * would decode a literal `+` in the token as a space.
     */
    private readToken(fragment: string | null): string {
        if (!fragment) {
            return '';
        }
        for (const pair of fragment.split('&')) {
            const separator = pair.indexOf('=');
            if (separator > -1 && pair.slice(0, separator) === 'token') {
                return pair.slice(separator + 1);
            }
        }
        return '';
    }

    /** A bad token must not be distinguishable from an expired one. */
    private fail(): void {
        this.verifying = false;
        this.failed = true;
    }
}
