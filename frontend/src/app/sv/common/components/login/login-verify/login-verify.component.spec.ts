import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { Location } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { LoginVerifyComponent } from './login-verify.component';
import { OtpLoginService } from '../../../../../service/otp-login.service';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from '../../../../../route-constants';
import { AuthService } from '../../../../../service/auth.service';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('LoginVerifyComponent', () => {

    let fixture: ComponentFixture<LoginVerifyComponent>;
    let otp: MockedObject<OtpLoginService>;
    let router: MockedObject<Router>;
    let location: MockedObject<Location>;
    let authService: MockedObject<AuthService>;

    /** Builds the component with a given URL fragment. Call once per spec. */
    const build = (fragment: string | null): LoginVerifyComponent => {
        TestBed.configureTestingModule({
            imports: [LoginVerifyComponent],
            providers: [
                { provide: OtpLoginService, useValue: otp },
                { provide: Router, useValue: router },
                { provide: Location, useValue: location },
                { provide: ActivatedRoute, useValue: { snapshot: { fragment } } },
                { provide: AuthService, useValue: authService }
            ]
        });

        fixture = TestBed.createComponent(LoginVerifyComponent);
        fixture.detectChanges();
        return fixture.componentInstance;
    };

    beforeEach(() => {
        otp = spyObj<OtpLoginService>('OtpLoginService', ['request', 'verifyCode', 'verifyLink']);
        router = spyObj<Router>('Router', ['navigate']);
        location = spyObj<Location>('Location', ['replaceState']);
        authService = spyObj<AuthService>('AuthService', ['sessionChanged', 'peekLoginSource']);
        authService.peekLoginSource.mockReturnValue('direct');
        otp.verifyLink.mockReturnValue(of(undefined));
    });

    it('should read the token from the fragment and post it', () => {
        build('token=abc123');

        expect(otp.verifyLink).toHaveBeenCalledWith('abc123', 'direct');
    });

    // The stub supplies what the ROUTER hands the component, which is already
    // percent-decoded — UrlSerializer.parseFragment() runs decodeURIComponent on the
    // fragment before any component sees it (router.mjs:608). So a link carrying
    // `#token=abc%2Fdef%3D%3D` arrives here as `token=abc/def==`.
    it('should pass the router-decoded token through unchanged', () => {
        build('token=abc/def==');

        expect(otp.verifyLink).toHaveBeenCalledWith('abc/def==', 'direct');
    });

    // The router decodes with decodeURIComponent, which never turns `+` into a space —
    // unlike URLSearchParams. Decoding a second time here would be at best a no-op and
    // at worst a URIError on a mangled link.
    it('should preserve a literal plus sign in the token', () => {
        build('token=abc+def');

        expect(otp.verifyLink).toHaveBeenCalledWith('abc+def', 'direct');
    });

    it('should not throw on a link mangled into invalid percent-encoding', () => {
        expect(() => build('token=ab%zz')).not.toThrow();
        expect(otp.verifyLink).toHaveBeenCalledWith('ab%zz', 'direct');
    });

    it('reads whichever source this browser last saved, not a hardcoded one', () => {
        authService.peekLoginSource.mockReturnValue('welcome');

        build('token=abc123');

        expect(otp.verifyLink).toHaveBeenCalledWith('abc123', 'welcome');
    });

    it('should strip the fragment BEFORE posting the token', () => {
        const order: string[] = [];
        location.replaceState.mockImplementation(() => { order.push('replaceState'); });
        otp.verifyLink.mockImplementation(() => { order.push('verifyLink'); return of(undefined); });

        build('token=abc123');

        expect(order, 'a slow or failed request must not leave the token in the address bar').toEqual(['replaceState', 'verifyLink']);
        expect(location.replaceState).toHaveBeenCalledWith('/login/verify');
    });

    it('should navigate to the after-login route on success', () => {
        build('token=abc123');

        expect(router.navigate).toHaveBeenCalledWith([AFTER_LOGIN_AND_REGISTRATION_PATH]);
    });

    it('should show the invalid-link state on a 401', () => {
        otp.verifyLink.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 401 })));

        const component = build('token=abc123');
        fixture.detectChanges();

        expect(component.failed).toBe(true);
        expect(component.verifying).toBe(false);
        expect(router.navigate).not.toHaveBeenCalled();
        expect(fixture.nativeElement.textContent).toContain('no longer valid');
    });

    it('says the server is closed to new accounts, not that the link is bad', () => {
        otp.verifyLink.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403, error: { errorCode: 'SignUpClosed' } })));

        build('token=abc123');

        expect(fixture.nativeElement.textContent).toContain('does not accept new accounts');
        expect(fixture.nativeElement.textContent).not.toContain('no longer valid');
    });

    it('should show the invalid-link state on a network failure', () => {
        otp.verifyLink.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));

        const component = build('token=abc123');

        expect(component.failed).toBe(true);
    });

    it('should show the invalid-link state when there is no fragment at all', () => {
        const component = build(null);

        expect(component.failed).toBe(true);
        expect(otp.verifyLink).not.toHaveBeenCalled();
    });

    it('should show the invalid-link state when the fragment has no token key', () => {
        const component = build('something=else');

        expect(component.failed).toBe(true);
        expect(otp.verifyLink).not.toHaveBeenCalled();
    });

    it('should never issue a GET — consumption must be a POST the app makes', () => {
        build('token=abc123');

        // verifyLink is the only consuming call, and OtpLoginService posts it. This
        // spec guards the component against ever growing a GET-on-load shortcut: the
        // backend answers 405 to GET /auth/otp/verify-link so that an email security
        // scanner pre-fetching the link cannot burn the token.
        expect(otp.verifyLink).toHaveBeenCalledTimes(1);
    });
});
