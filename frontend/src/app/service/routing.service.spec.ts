import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { firstValueFrom, of, throwError } from 'rxjs';
import { RoutingService } from './routing.service';
import { AuthService } from './auth.service';
import { CONSOLE_SIGN_IN_ATTEMPT, StartedConsoleSignIn } from './console-sign-in';
import { spyObj } from '../../testing/spy-obj';

describe('RoutingService', () => {
    it('clears the console sign-in attempt once a sign-in lands, so a later sign-out is not read as a failure', async () => {
        const auth = spyObj<AuthService>('AuthService', ['clearLoginSource', 'registrationCompleted$', 'takeSavedRequestPath']);
        auth.registrationCompleted$.mockReturnValue(of(true));
        auth.takeSavedRequestPath.mockReturnValue('/open?bucket=photos');
        const attempt = spyObj<StartedConsoleSignIn>('StartedConsoleSignIn', ['clear']);
        TestBed.configureTestingModule({
            providers: [
                provideRouter([]),
                { provide: AuthService, useValue: auth },
                { provide: CONSOLE_SIGN_IN_ATTEMPT, useValue: attempt },
            ],
        });

        const landing = await firstValueFrom(TestBed.inject(RoutingService).routeAfterLogin$());

        expect(attempt.clear).toHaveBeenCalledTimes(1);
        expect(TestBed.inject(Router).serializeUrl(landing)).toBe('/open?bucket=photos');
    });

    // A console sign-in whose session did not stick still lands on after-login: keeping the record
    // is what stops the sign-in page from starting it again in a loop.
    it('keeps the console sign-in attempt when the server does not confirm a session', async () => {
        const auth = spyObj<AuthService>('AuthService', ['clearLoginSource', 'registrationCompleted$', 'takeSavedRequestPath']);
        auth.registrationCompleted$.mockReturnValue(throwError(() => new Error('401')));
        auth.takeSavedRequestPath.mockReturnValue('/open?bucket=photos');
        const attempt = spyObj<StartedConsoleSignIn>('StartedConsoleSignIn', ['clear']);
        TestBed.configureTestingModule({
            providers: [
                provideRouter([]),
                { provide: AuthService, useValue: auth },
                { provide: CONSOLE_SIGN_IN_ATTEMPT, useValue: attempt },
            ],
        });

        await firstValueFrom(TestBed.inject(RoutingService).routeAfterLogin$());

        expect(attempt.clear).not.toHaveBeenCalled();
    });
});
