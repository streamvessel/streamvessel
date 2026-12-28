import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ServerConfigStateService } from '../../../service/server-config/server-config-state.service';
import { configServing } from '../../../service/server-config/server-features.testing';
import { provideRouter, Router, UrlTree } from '@angular/router';
import { provideLocationMocks } from '@angular/common/testing';
import { BehaviorSubject, Observable, firstValueFrom, of } from 'rxjs';
import { AuthService } from '../../../service/auth.service';
import { FeaturesService } from '../../../service/features.service';
import { AccountService } from './account.service';
import { registeredIfSignedInGuard } from './registered-if-signed-in.guard';
import { SV_ROUTES } from '../../sv-routing.module';
import { spyObj } from '../../../../testing/spy-obj';

const STATE = { url: '/mcp' } as any;

describe('registeredIfSignedInGuard', () => {

    let signedIn$: BehaviorSubject<boolean>;
    let account: MockedObject<AccountService>;
    let loginOff: boolean;

    beforeEach(() => {
        signedIn$ = new BehaviorSubject<boolean>(false);
        loginOff = false;
        account = spyObj<AccountService>('AccountService', ['getRegistrationCompleted']);
        account.getRegistrationCompleted.mockReturnValue(of(true));

        TestBed.configureTestingModule({
            providers: [
                { provide: AuthService, useValue: { signedIn$ } },
                { provide: AccountService, useValue: account },
                { provide: FeaturesService, useValue: { isEnabled: (f: string) => f === 'DISABLE_LOGIN' && loginOff } },
                provideRouter([]),
                provideLocationMocks(),
            ]
        });
    });

    const run = () => TestBed.runInInjectionContext(() => registeredIfSignedInGuard({} as any, STATE) as Observable<boolean | UrlTree>);

    const url = (result: boolean | UrlTree) => TestBed.inject(Router).serializeUrl(result as UrlTree);

    it('lets a signed-out visitor see the page, and asks the backend nothing on their behalf', async () => {
        signedIn$.next(false);

        expect(await firstValueFrom(run())).toBe(true);
        expect(account.getRegistrationCompleted).not.toHaveBeenCalled();
    });

    it('lets a registered user through', async () => {
        signedIn$.next(true);

        expect(await firstValueFrom(run())).toBe(true);
        expect(account.getRegistrationCompleted).toHaveBeenCalled();
    });

    it('sends a signed-in user who has not finished registering to My profile', async () => {
        signedIn$.next(true);
        account.getRegistrationCompleted.mockReturnValue(of(false));

        expect(url(await firstValueFrom(run()))).toBe('/my-profile');
    });

    it('sends the visitor home where this build has no sign-in to offer', async () => {
        loginOff = true;
        signedIn$.next(false);

        expect(url(await firstValueFrom(run()))).toBe('/');
        expect(account.getRegistrationCompleted).not.toHaveBeenCalled();
    });
});

describe('the mcp route', () => {

    let registrationChecks: number;
    let signedIn$: BehaviorSubject<boolean>;

    const MCP_ROUTES = SV_ROUTES.filter(route => route.path === 'mcp');

    beforeEach(() => {
        registrationChecks = 0;
        signedIn$ = new BehaviorSubject<boolean>(false);

        TestBed.configureTestingModule({
            providers: [
                { provide: AuthService, useValue: { signedIn$ } },
                // MCP is on in every build; the route matches only where it is.
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => flag === 'MCP' } },
                { provide: AccountService, useValue: { getRegistrationCompleted: () => {
                            registrationChecks++;
                            return of(true);
                        } } },
                provideRouter(MCP_ROUTES),
                provideLocationMocks(),
            ]
        });
    });

    it('opens to a signed-out visitor without asking the backend about them', async () => {
        const router = TestBed.inject(Router);

        await router.navigateByUrl('/mcp');

        expect(router.url).toBe('/mcp');
        expect(registrationChecks).toBe(0);
    });

    it('checks registration once the user is signed in', async () => {
        signedIn$.next(true);
        const router = TestBed.inject(Router);

        await router.navigateByUrl('/mcp');

        expect(router.url).toBe('/mcp');
        expect(registrationChecks).toBe(1);
    });

    it('matches nothing on a server that does not serve MCP', async () => {
        TestBed.inject(ServerConfigStateService).set(configServing({ mcp: false }));
        const router = TestBed.inject(Router);

        await expect(router.navigateByUrl('/mcp')).rejects.toThrow();
        expect(router.url).not.toBe('/mcp');
    });
});
