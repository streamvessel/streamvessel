import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { CheckboxModule } from 'primeng/checkbox';
import { of, throwError } from 'rxjs';
import { MyProfileComponent } from './my-profile.component';
import { AccountService } from '../../service/account.service';
import { AnalyticsService } from '../../../../service/analytics.service';
import { AFTER_LOGIN_AND_REGISTRATION_PATH } from '../../../../route-constants';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { By } from '@angular/platform-browser';
import { environment } from '../../../../../environments/environment';
import { useChosenServer } from '../../../../service/backend-url';
import { spyObj } from '../../../../../testing/spy-obj';

describe('MyProfileComponent', () => {
    let account: MockedObject<AccountService>;
    let router: MockedObject<Router>;
    let analytics: MockedObject<AnalyticsService>;

    function profile(acceptedTermsOfService: boolean) {
        return { id: 7, email: 'user@example.com', firstName: 'A', lastName: 'B', acceptedTermsOfService };
    }

    beforeEach(() => {
        account = spyObj<AccountService>('AccountService', ['getAccountData', 'saveAccountData']);
        account.saveAccountData.mockReturnValue(of({}));
        router = spyObj<Router>('Router', ['navigate']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackSignUp']);

        TestBed.configureTestingModule({
            // CheckboxModule must be real, not schema-stubbed: the terms control needs a value accessor.
            imports: [ReactiveFormsModule, CheckboxModule],
            declarations: [MyProfileComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: AccountService, useValue: account },
                { provide: Router, useValue: router },
                { provide: AnalyticsService, useValue: analytics },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
            ],
        });
    });

    it('says something when the account cannot be read', () => {
        const toasts = TestBed.inject(MessageService) as MockedObject<MessageService>;
        account.getAccountData.mockReturnValue(throwError(() => new HostGrantDeniedError('app.example.com')));

        TestBed.createComponent(MyProfileComponent).detectChanges();

        expect(toasts.add).toHaveBeenCalledWith(expect.objectContaining({
            summary: 'Allow access to app.example.com and try again.',
        }));
    });

    // The error text carries the request URL; this screen must not paste it into a toast.
    it('keeps the plain sentence for a failure that is not about permission', () => {
        const toasts = TestBed.inject(MessageService) as MockedObject<MessageService>;
        account.getAccountData.mockReturnValue(throwError(() => new Error('Http failure response for https://app.example.com/be/api/users/me: 500 OK')));

        TestBed.createComponent(MyProfileComponent).detectChanges();

        expect(toasts.add).toHaveBeenCalledWith(expect.objectContaining({
            summary: 'Your account details could not be loaded.',
        }));
    });

    it('says the same thing when saving hits the same wall', () => {
        const toasts = TestBed.inject(MessageService) as MockedObject<MessageService>;
        account.saveAccountData.mockReturnValue(throwError(() => new HostGrantDeniedError('app.example.com')));
        const component = create(true);
        component.accountForm.patchValue({ firstName: 'A', lastName: 'B' });

        component.onSubmit();

        expect(toasts.add).toHaveBeenCalledWith(expect.objectContaining({
            summary: 'Allow access to app.example.com and try again.',
        }));
    });

    function create(acceptedTermsOfService: boolean): MyProfileComponent {
        account.getAccountData.mockReturnValue(of(profile(acceptedTermsOfService)));
        const fixture = TestBed.createComponent(MyProfileComponent);
        fixture.detectChanges();
        return fixture.componentInstance;
    }

    it('continues to after-login once a first-time user accepts the terms', () => {
        const component = create(false);
        component.accountForm.patchValue({ acceptedTermsOfService: true });

        component.onSubmit();

        expect(analytics.trackSignUp).toHaveBeenCalled();
        expect(router.navigate).toHaveBeenCalledTimes(1);
        expect(router.navigate).toHaveBeenCalledWith([AFTER_LOGIN_AND_REGISTRATION_PATH]);
    });

    it('stays put when an existing user edits their profile', () => {
        const component = create(true);
        component.accountForm.patchValue({ firstName: 'Alex' });

        component.onSubmit();

        expect(analytics.trackSignUp).not.toHaveBeenCalled();
        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('does not save while the terms are unaccepted', () => {
        const component = create(false);

        component.onSubmit();

        expect(account.saveAccountData).not.toHaveBeenCalled();
    });

    describe('the server line', () => {

        let originalTarget: string;

        beforeEach(() => {
            originalTarget = environment.target;
        });

        afterEach(() => {
            environment.target = originalTarget;
            useChosenServer('');
        });

        function render() {
            account.getAccountData.mockReturnValue(of(profile(true)));
            const fixture = TestBed.createComponent(MyProfileComponent);
            fixture.detectChanges();
            return fixture;
        }

        it('names the server a packaged app signs in to, and how to change it', () => {
            environment.target = 'extension';
            useChosenServer('https://sv.example.com');

            const fixture = render();

            expect(fixture.debugElement.query(By.css('#server')).nativeElement.value).toBe('sv.example.com');
            expect(fixture.debugElement.query(By.css('[data-testid="profile-server-note"]'))).toBeTruthy();
        });

        it('is absent on web, which has no other server', () => {
            environment.target = 'web';

            expect(render().debugElement.query(By.css('#server'))).toBeNull();
        });
    });
});
