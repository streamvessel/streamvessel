import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed, fakeAsync, tick, discardPeriodicTasks } from '@angular/core/testing';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { NgForm } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { of, throwError } from 'rxjs';
import { EmailLoginComponent } from './email-login.component';
import { OtpLoginService } from '../../../../../service/otp-login.service';
import { FeaturesService } from '../../../../../service/features.service';
import { HostGrantDeniedError } from '../../../../../service/client-token';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from '../../../../../route-constants';
import { environment } from '../../../../../../environments/environment';
import { AuthService } from '../../../../../service/auth.service';
import { spyObj } from '../../../../../../testing/spy-obj';

const httpError = (status: number) => throwError(() => new HttpErrorResponse({ status, statusText: 'Error' }));

describe('EmailLoginComponent address step', () => {

    let fixture: ComponentFixture<EmailLoginComponent>;
    let component: EmailLoginComponent;
    let otp: MockedObject<OtpLoginService>;

    beforeEach(() => {
        otp = spyObj<OtpLoginService>('OtpLoginService', ['request', 'verifyCode', 'verifyLink']);

        TestBed.configureTestingModule({
            imports: [EmailLoginComponent],
            providers: [
                { provide: OtpLoginService, useValue: otp },
                { provide: Router, useValue: spyObj<Router>('Router', ['navigate', 'navigateByUrl']) },
                { provide: FeaturesService, useValue: spyObj<FeaturesService>('FeaturesService', ['isEnabled']) },
                { provide: AuthService, useValue: spyObj<AuthService>('AuthService', ['sessionChanged']) }
            ]
        });

        fixture = TestBed.createComponent(EmailLoginComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    const text = () => fixture.nativeElement.textContent as string;

    it('should advance to the code step on a 202', () => {
        otp.request.mockReturnValue(of(undefined));
        component.emailControl.setValue('alex@example.com');

        component.submitEmail();
        fixture.detectChanges();

        expect(otp.request).toHaveBeenCalledWith('alex@example.com');
        expect(component.step).toBe('code');
    });

    it('should show a field error and stay on the address step on a 400', () => {
        otp.request.mockReturnValue(httpError(400));
        component.emailControl.setValue('alex@example.com');

        component.submitEmail();
        fixture.detectChanges();

        expect(component.step).toBe('email');
        expect(component.addressError).toBeTruthy();
        expect(component.sendError).toBe('');
        expect(component.submitting, 'the button must not stay disabled after a failure').toBe(false);
    });

    // The whole point of the task. A 403 is a missing CSRF token; a 404 is the server not
    // deployed yet. Treating either as success sends the user to a code screen for an
    // email that never left.
    for (const status of [403, 404, 500, 0]) {
        it(`should stay on the address step with a generic error on a ${status}`, () => {
            otp.request.mockReturnValue(httpError(status));
            component.emailControl.setValue('alex@example.com');

            component.submitEmail();
            fixture.detectChanges();

            expect(component.step).toBe('email');
            expect(component.sendError).toBeTruthy();
            expect(component.addressError).toBe('');
        });
    }

    it('should not call the backend with an invalid address', () => {
        component.emailControl.setValue('not-an-address');

        component.submitEmail();

        expect(otp.request).not.toHaveBeenCalled();
    });

    it('should not call the backend with an address over 255 characters', () => {
        component.emailControl.setValue('a'.repeat(250) + '@example.com');

        component.submitEmail();

        expect(otp.request).not.toHaveBeenCalled();
    });

    it('should tell the user nothing about whether the account exists', () => {
        otp.request.mockReturnValue(of(undefined));
        component.emailControl.setValue('alex@example.com');

        component.submitEmail();
        fixture.detectChanges();

        expect(text()).toContain('If');
        expect(text()).toContain('has an account');
        expect(text()).toContain('alex@example.com');
    });

    it('should render the submit button before anything is typed', () => {
        const submit = fixture.debugElement.query(By.css('[data-testid="email-login-submit"]'));

        expect(submit, 'address step must render its submit button').toBeTruthy();
    });

    // Regression guard for a failure Karma cannot otherwise see, because every other
    // spec here calls submitEmail() directly. `(ngSubmit)` is an output of NgForm, and
    // NgForm ships in FormsModule — not ReactiveFormsModule. Drop FormsModule from the
    // component's imports and this binding silently becomes a listener for an event
    // nothing dispatches, so clicking submit does a native GET form post and reloads
    // the SPA. Every unit spec stays green; only e2e fails, two tasks downstream.
    it('should let Angular own the form submit event rather than the browser', () => {
        const form = fixture.debugElement.query(By.directive(NgForm));

        expect(form, 'the address form needs FormsModule for (ngSubmit) to fire').toBeTruthy();
    });

    it('should tell the user why nothing was sent when the address is invalid', () => {
        component.emailControl.setValue('alex@');

        component.submitEmail();
        fixture.detectChanges();

        expect(otp.request).not.toHaveBeenCalled();
        expect(component.addressError, 'a rejected address must say so rather than silently doing nothing').toBeTruthy();
        expect(fixture.debugElement.query(By.css('[data-testid="email-login-address-error"]'))).toBeTruthy();
    });

    it('names the host when the grant is refused', () => {
        otp.request.mockReturnValue(throwError(() => new HostGrantDeniedError('app.streamvessel.com')));
        component.emailControl.setValue('user@example.com');

        component.submitEmail();

        expect(component.sendError).toContain('app.streamvessel.com');
        expect(component.step).toBe('email');
    });
});

describe('EmailLoginComponent code step', () => {

    let fixture: ComponentFixture<EmailLoginComponent>;
    let component: EmailLoginComponent;
    let otp: MockedObject<OtpLoginService>;
    let router: MockedObject<Router>;
    let authService: MockedObject<AuthService>;
    let features: MockedObject<FeaturesService>;
    let originalTarget: string;

    beforeEach(() => {
        originalTarget = environment.target;

        otp = spyObj<OtpLoginService>('OtpLoginService', ['request', 'verifyCode', 'verifyLink']);
        router = spyObj<Router>('Router', ['navigate', 'navigateByUrl']);
        authService = spyObj<AuthService>('AuthService', ['sessionChanged']);
        features = spyObj<FeaturesService>('FeaturesService', ['isEnabled']);
        features.isEnabled.mockReturnValue(false);

        TestBed.configureTestingModule({
            imports: [EmailLoginComponent],
            providers: [
                { provide: OtpLoginService, useValue: otp },
                { provide: Router, useValue: router },
                { provide: FeaturesService, useValue: features },
                { provide: AuthService, useValue: authService }
            ]
        });

        fixture = TestBed.createComponent(EmailLoginComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    /** Drives the component to the code step. Call inside fakeAsync — it starts the cooldown. */
    const reachCodeStep = () => {
        otp.request.mockReturnValue(of(undefined));
        component.emailControl.setValue('alex@example.com');
        component.submitEmail();
        fixture.detectChanges();
    };

    it('should navigate to the after-login route when the code is accepted', fakeAsync(() => {
        reachCodeStep();
        otp.verifyCode.mockReturnValue(of(undefined));
        component.codeControl.setValue('123456');

        component.submitCode();

        expect(otp.verifyCode).toHaveBeenCalledWith('alex@example.com', '123456', 'direct');
        expect(router.navigate).toHaveBeenCalledWith([AFTER_LOGIN_AND_REGISTRATION_PATH]);
        discardPeriodicTasks();
    }));

    it('forwards the source it was given, not the default', fakeAsync(() => {
        component.source = 'account_panel';
        reachCodeStep();
        otp.verifyCode.mockReturnValue(of(undefined));
        component.codeControl.setValue('123456');

        component.submitCode();

        expect(otp.verifyCode).toHaveBeenCalledWith('alex@example.com', '123456', 'account_panel');
        discardPeriodicTasks();
    }));

    it('should show one generic message and clear the input on a 401', fakeAsync(() => {
        reachCodeStep();
        otp.verifyCode.mockReturnValue(httpError(401));
        component.codeControl.setValue('000000');

        component.submitCode();
        fixture.detectChanges();

        expect(component.codeError).toBeTruthy();
        expect(component.codeControl.value).toBe('');
        expect(component.step).toBe('code');
        expect(router.navigate).not.toHaveBeenCalled();
        expect(component.submitting, 'the button must not stay disabled after a failure').toBe(false);
        discardPeriodicTasks();
    }));

    it('says the server is closed to new accounts when it refuses the address', fakeAsync(() => {
        reachCodeStep();
        otp.verifyCode.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403, error: { errorCode: 'SignUpClosed' } })));
        component.codeControl.setValue('123456');

        component.submitCode();

        expect(component.sendError).toContain('does not accept new accounts');
        expect(component.codeError).toBe('');
        discardPeriodicTasks();
    }));

    it('should not blame the code for a failure that was not a rejection', fakeAsync(() => {
        reachCodeStep();
        otp.verifyCode.mockReturnValue(httpError(403));
        component.codeControl.setValue('123456');

        component.submitCode();
        fixture.detectChanges();

        expect(component.codeError, 'a 403 is a CSRF problem, not a wrong code — saying so sends the user in a loop').toBe('');
        expect(component.sendError).toBeTruthy();
        expect(component.codeControl.value, 'a valid code must not be cleared').toBe('123456');
        discardPeriodicTasks();
    }));

    it('should not submit a code shorter than six digits', fakeAsync(() => {
        reachCodeStep();
        component.codeControl.setValue('12345');

        component.submitCode();

        expect(otp.verifyCode).not.toHaveBeenCalled();
        discardPeriodicTasks();
    }));

    it('should count the cooldown down and re-enable the resend button', fakeAsync(() => {
        reachCodeStep();
        const resendButton = () => fixture.debugElement.query(By.css('[data-testid="email-login-resend"]')).nativeElement as HTMLButtonElement;

        expect(component.cooldownSeconds).toBe(60);
        expect(resendButton().disabled, 'resend is held during the cooldown').toBe(true);

        tick(59_000);
        expect(component.cooldownSeconds).toBe(1);

        tick(1_000);
        fixture.detectChanges();
        expect(component.cooldownSeconds).toBe(0);
        expect(resendButton().disabled, 'resend must re-enable when the cooldown expires').toBe(false);
        discardPeriodicTasks();
    }));

    it('should ignore a resend while the cooldown is running', fakeAsync(() => {
        reachCodeStep();
        otp.request.mockClear();

        component.resend();

        expect(otp.request).not.toHaveBeenCalled();
        discardPeriodicTasks();
    }));

    it('should re-request the same address once the cooldown expires', fakeAsync(() => {
        reachCodeStep();
        tick(60_000);
        otp.request.mockClear();
        otp.request.mockReturnValue(of(undefined));

        component.resend();

        expect(otp.request).toHaveBeenCalledWith('alex@example.com');
        expect(component.resendsUsed).toBe(1);
        discardPeriodicTasks();
    }));

    it('should stop offering resends after three', fakeAsync(() => {
        reachCodeStep();
        otp.request.mockReturnValue(of(undefined));

        for (let i = 0; i < 3; i++) {
            tick(60_000);
            component.resend();
        }
        tick(60_000);
        otp.request.mockClear();

        component.resend();

        expect(component.resendsUsed).toBe(3);
        expect(otp.request).not.toHaveBeenCalled();
        fixture.detectChanges();
        expect(fixture.debugElement.query(By.css('[data-testid="email-login-resend"]')), 'the resend control must disappear once the cap is reached').toBeNull();
        discardPeriodicTasks();
    }));

    it('should show the generic error, not a field error, when a resend fails', fakeAsync(() => {
        reachCodeStep();
        tick(60_000);
        otp.request.mockReturnValue(httpError(400));

        component.resend();
        fixture.detectChanges();

        expect(component.sendError).toBeTruthy();
        expect(component.addressError).toBe('');
        expect(fixture.debugElement.query(By.css('[data-testid="email-login-send-error"]')), 'a failed resend must be visible on the code step, not just in component state').toBeTruthy();
        discardPeriodicTasks();
    }));

    it('should drop a stale code error once a resend succeeds', fakeAsync(() => {
        reachCodeStep();
        otp.verifyCode.mockReturnValue(httpError(401));
        component.codeControl.setValue('000000');
        component.submitCode();
        tick(60_000);
        otp.request.mockReturnValue(of(undefined));

        component.resend();
        fixture.detectChanges();

        expect(component.codeError, 'a re-sent code must not still say the old one failed').toBe('');
        discardPeriodicTasks();
    }));

    it('should not spend a resend that never reached the server', fakeAsync(() => {
        reachCodeStep();
        tick(60_000);
        otp.request.mockReturnValue(httpError(500));

        component.resend();

        expect(component.resendsUsed, 'a failed send mails nothing, so it must not count').toBe(0);
        discardPeriodicTasks();
    }));

    it('should not leave the cooldown ticking after the component is destroyed', fakeAsync(() => {
        reachCodeStep();

        fixture.destroy();
        tick(60_000);
        // No discardPeriodicTasks(): if ngOnDestroy stopped the timer there is nothing
        // left to discard, and if it did not, fakeAsync fails this spec on exit with
        // "1 periodic timer(s) still in the queue" — which is the point.
    }));

    it('should reset everything when the user picks another address', fakeAsync(() => {
        reachCodeStep();
        tick(60_000);
        otp.request.mockReturnValue(of(undefined));
        component.resend();
        component.codeControl.setValue('123456');

        component.restart();
        fixture.detectChanges();

        expect(component.step).toBe('email');
        expect(component.codeControl.value).toBe('');
        expect(component.resendsUsed).toBe(0);
        expect(component.cooldownSeconds).toBe(0);
        discardPeriodicTasks();
    }));

    it('sends a packaged client through after-login too', () => {
        environment.target = 'extension';
        otp.verifyCode.mockReturnValue(of(undefined));
        component.submittedEmail = 'user@example.com';
        component.codeControl.setValue('123456');

        component.submitCode();

        expect(router.navigate).toHaveBeenCalledTimes(1);

        expect(router.navigate).toHaveBeenCalledWith([AFTER_LOGIN_AND_REGISTRATION_PATH]);
        expect(router.navigateByUrl).not.toHaveBeenCalled();
    });

    it('still sends a web client to after-login', () => {
        environment.target = 'web';
        otp.verifyCode.mockReturnValue(of(undefined));
        component.submittedEmail = 'user@example.com';
        component.codeControl.setValue('123456');

        component.submitCode();

        expect(router.navigate).toHaveBeenCalledTimes(1);

        expect(router.navigate).toHaveBeenCalledWith([AFTER_LOGIN_AND_REGISTRATION_PATH]);
    });
});
