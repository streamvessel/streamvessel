import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router, UrlTree } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';
import { isLoggedOutGuard } from './is-logged-out.guard';
import { AuthService } from './auth.service';
import { spyObj } from '../../testing/spy-obj';

describe('isLoggedOutGuard', () => {
    let auth: MockedObject<AuthService>;

    const run = () => TestBed.runInInjectionContext(() => isLoggedOutGuard({} as any, {} as any) as any);

    beforeEach(() => {
        auth = spyObj<AuthService>('AuthService', ['isUserLoggedIn']);
        TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: auth }] });
        TestBed.inject(Router);
    });

    it('lets a signed-out visitor through', async () => {
        auth.isUserLoggedIn.mockReturnValue(of(false));
        expect(await firstValueFrom(run())).toBe(true);
    });

    // Whatever the target: after-login is where the terms get checked.
    it('sends a signed-in visitor to after-login', async () => {
        auth.isUserLoggedIn.mockReturnValue(of(true));
        expect((await firstValueFrom(run()) as UrlTree).toString()).toBe('/after-login');
    });
});
