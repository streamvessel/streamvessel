import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, UrlTree } from '@angular/router';
import { provideLocationMocks } from '@angular/common/testing';
import { Observable, firstValueFrom, of } from 'rxjs';
import { AuthService } from '../../../service/auth.service';
import { AccountService } from './account.service';
import { registeredKeepingUrlGuard } from './registered-keeping-url.guard';
import { spyObj } from '../../../../testing/spy-obj';

const URL = '/mcp/connect?continue=%2Fbe%2Foauth%2Fauthorize%3Fclient_id%3Dabc';

describe('registeredKeepingUrlGuard', () => {

    let account: MockedObject<AccountService>;
    let auth: MockedObject<AuthService>;

    beforeEach(() => {
        account = spyObj<AccountService>('AccountService', ['getRegistrationCompleted']);
        auth = spyObj<AuthService>('AuthService', ['saveRequestPath']);
        TestBed.configureTestingModule({
            providers: [
                { provide: AccountService, useValue: account },
                { provide: AuthService, useValue: auth },
                provideRouter([]),
                provideLocationMocks(),
            ]
        });
    });

    const run = () => TestBed.runInInjectionContext(() => registeredKeepingUrlGuard({} as any, { url: URL } as any) as Observable<boolean | UrlTree>);

    it('lets a registered user through', async () => {
        account.getRegistrationCompleted.mockReturnValue(of(true));

        expect(await firstValueFrom(run())).toBe(true);
        expect(auth.saveRequestPath).not.toHaveBeenCalled();
    });

    // The authorize request behind the link is still waiting; the explorer is the wrong place
    // to land after accepting the terms.
    it('sends an unregistered user to My profile, keeping the page to come back to', async () => {
        account.getRegistrationCompleted.mockReturnValue(of(false));

        const result = await firstValueFrom(run());

        expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/my-profile');
        expect(auth.saveRequestPath).toHaveBeenCalledWith(URL);
    });
});
