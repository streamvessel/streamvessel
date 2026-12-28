import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { CONSOLE_SIGN_IN_ATTEMPT } from './console-sign-in';
import { ConsoleWatcher } from './console-watcher';
import { FederatedSignIn } from './federated-sign-in';
import { BrandingService } from './server-config/branding.service';
import { ServerConfigStateService } from './server-config/server-config-state.service';
import { configServing, dedicatedInstall } from './server-config/server-features.testing';
import { spyObj } from '../../testing/spy-obj';

// What a build without the Enterprise code does when its server reports a dedicated install.
describe('a dedicated install in a build with no code for one', () => {
    let auth: MockedObject<AuthService>;

    beforeEach(() => {
        auth = spyObj<AuthService>('AuthService', ['signOutForConsole']);
        TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: auth }] });
        TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
    });

    it('shows Stream Vessel\'s own branding', () => {
        const branding = TestBed.inject(BrandingService);
        const title = document.title;
        branding.start();

        expect(branding.branding).toBeNull();
        expect(document.title).toBe(title);
    });

    it('signs a signed-in user out, having no console to ask, and stops on the login page', async () => {
        const watcher = TestBed.inject(ConsoleWatcher);

        expect(watcher.settled()).toBe(false);
        expect(await firstValueFrom(watcher.confirm('/s3-explorer'))).toBe(false);
        expect(auth.signOutForConsole).toHaveBeenCalledWith('/s3-explorer', true);
    });

    it('lets a signed-in user in where the server has no console to ask', async () => {
        const watcher = TestBed.inject(ConsoleWatcher);

        for (const state of [configServing({}), dedicatedInstall('none'), { kind: 'not-read' } as const]) {
            TestBed.inject(ServerConfigStateService).set(state);
            expect(watcher.settled()).toBe(true);
            expect(await firstValueFrom(watcher.confirm('/s3-explorer'))).toBe(true);
        }
        expect(auth.signOutForConsole).not.toHaveBeenCalled();
    });

    it('offers no provider sign-in and keeps no record of one', () => {
        expect(TestBed.inject(FederatedSignIn).available).toBe(false);
        expect(() => TestBed.inject(CONSOLE_SIGN_IN_ATTEMPT).clear()).not.toThrow();
    });
});
