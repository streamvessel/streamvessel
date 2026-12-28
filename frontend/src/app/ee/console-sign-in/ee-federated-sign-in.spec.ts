import type { Mock, MockedObject } from 'vitest';
import { spyObj } from '../../../testing/spy-obj';
import { TestBed } from '@angular/core/testing';
import { EeFederatedSignIn } from './ee-federated-sign-in';
import { CONSOLE_SIGN_IN_ATTEMPT } from '../../service/console-sign-in';
import { BrandingService } from '../../service/server-config/branding.service';
import { CONSOLE_SIGN_IN_START, ConsoleSignInAttempt, LEAVE_FOR_CONSOLE } from './console-sign-in';
import { ServerConfigStateService } from '../../service/server-config/server-config-state.service';
import { configServing, dedicatedInstall } from '../../service/server-config/server-features.testing';
import { EeBrandingService, PRIMARY_PAINTER } from '../branding/ee-branding.service';

describe('EeFederatedSignIn', () => {
    let start: string | null;
    let leave: Mock;
    let attempt: MockedObject<ConsoleSignInAttempt>;
    let store: ServerConfigStateService;
    let signIn: EeFederatedSignIn;

    beforeEach(() => {
        start = null;
        leave = vi.fn().mockName('leave');
        attempt = spyObj<ConsoleSignInAttempt>('attempt', ['started']);
        TestBed.configureTestingModule({
            providers: [
                EeFederatedSignIn,
                { provide: BrandingService, useClass: EeBrandingService },
                { provide: CONSOLE_SIGN_IN_START, useValue: () => start },
                { provide: CONSOLE_SIGN_IN_ATTEMPT, useValue: attempt },
                { provide: LEAVE_FOR_CONSOLE, useValue: leave },
                { provide: PRIMARY_PAINTER, useValue: () => undefined },
            ],
        });
        store = TestBed.inject(ServerConfigStateService);
        signIn = TestBed.inject(EeFederatedSignIn);
    });

    it('starts the console sign-in where there is one, recording it as the console page does', () => {
        start = 'https://console.acme.example/sv/pickup';
        store.set(dedicatedInstall());

        expect(signIn.available).toBe(true);
        signIn.signIn();

        expect(attempt.started).toHaveBeenCalledTimes(1);
        expect(leave).toHaveBeenCalledExactlyOnceWith('https://console.acme.example/sv/pickup');
    });

    it('goes to the provider\'s console until then', () => {
        store.set(dedicatedInstall());

        expect(signIn.available).toBe(true);
        signIn.signIn();

        expect(attempt.started).not.toHaveBeenCalled();
        expect(leave).toHaveBeenCalledExactlyOnceWith('https://console.acme.example/');
    });

    it('has nowhere to go without either, and goes nowhere', () => {
        store.set(configServing({}));

        expect(signIn.available).toBe(false);
        signIn.signIn();

        expect(leave).not.toHaveBeenCalled();
    });
});
