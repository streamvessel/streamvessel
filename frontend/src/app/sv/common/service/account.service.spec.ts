import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { AccountService } from './account.service';
import { AuthService } from '../../../service/auth.service';
import { spyObj } from '../../../../testing/spy-obj';
import { ServerConfigStateService } from '../../../service/server-config/server-config-state.service';
import { configServing, dedicatedInstall } from '../../../service/server-config/server-features.testing';

describe('AccountService', () => {
    let service: AccountService;
    let auth: MockedObject<AuthService>;
    let http: HttpTestingController;

    beforeEach(() => {
        auth = spyObj<AuthService>('AuthService', ['registrationChanged']);
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [{ provide: AuthService, useValue: auth }],
        });
        service = TestBed.inject(AccountService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('tells the session about a saved profile', () => {
        service.saveAccountData({ acceptedTermsOfService: true }).subscribe();
        http.expectOne('/be/api/users/me').flush({});

        expect(auth.registrationChanged).toHaveBeenCalledTimes(1);
    });

    it('says nothing when the save fails', () => {
        service.saveAccountData({}).subscribe({ error: () => { } });
        http.expectOne('/be/api/users/me').flush(null, { status: 500, statusText: 'error' });

        expect(auth.registrationChanged).not.toHaveBeenCalled();
    });

    it('keeps the server\'s answer on the shared install', () => {
        TestBed.inject(ServerConfigStateService).set(configServing({}));
        let completed: boolean | undefined;
        service.getRegistrationCompleted().subscribe(value => completed = value);
        http.expectOne('/be/api/users/me/registration').flush({ status: false });

        expect(completed).toBe(false);
    });

    it('counts a provider\'s user as registered whatever an older server says', () => {
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
        let completed: boolean | undefined;
        service.getRegistrationCompleted().subscribe(value => completed = value);
        http.expectOne('/be/api/users/me/registration').flush({ status: false });

        expect(completed).toBe(true);
    });
});
