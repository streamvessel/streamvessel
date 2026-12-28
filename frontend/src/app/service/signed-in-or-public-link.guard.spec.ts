import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { Observable, of } from 'rxjs';
import { AuthService } from './auth.service';
import { ConsoleWatcher } from './console-watcher';
import { signedInOrPublicLinkChildGuard, signedInOrPublicLinkGuard } from './is-logged-in.guard';
import { spyObj } from '../../testing/spy-obj';

describe('signedInOrPublicLinkGuard', () => {
    let auth: MockedObject<AuthService>;

    beforeEach(() => {
        auth = spyObj<AuthService>('AuthService', ['isUserLoggedIn', 'login']);
        auth.isUserLoggedIn.mockReturnValue(of(false));
        TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: auth }] });
    });

    const run = (url: string) => TestBed.runInInjectionContext(() => signedInOrPublicLinkGuard({} as ActivatedRouteSnapshot, { url } as RouterStateSnapshot));

    it('lets a visitor open a public link signed out', () => {
        expect(run('/p/svpl_abc')).toBe(true);
        expect(run('/p/svpl_abc?path=a%2F')).toBe(true);
        expect(auth.isUserLoggedIn).not.toHaveBeenCalled();
    });

    it('still asks for sign-in everywhere else, including a path that only starts with p', () => {
        for (const url of ['/s3-explorer', '/public-links', '/pp/x', '/']) {
            (run(url) as any).subscribe();
        }
        expect(auth.isUserLoggedIn).toHaveBeenCalledTimes(4);
        expect(auth.login).toHaveBeenCalledWith('/s3-explorer', 'forced');
    });
});

describe('the signed-in guards on an install that checks the console\'s user', () => {
    let auth: MockedObject<AuthService>;
    let watcher: MockedObject<ConsoleWatcher>;

    beforeEach(() => {
        auth = spyObj<AuthService>('AuthService', ['isUserLoggedIn', 'isSignInConfirmed', 'login']);
        auth.isUserLoggedIn.mockReturnValue(of(true));
        auth.isSignInConfirmed.mockReturnValue(true);
        watcher = spyObj<ConsoleWatcher>('ConsoleWatcher', ['settled', 'confirm']);
        watcher.settled.mockReturnValue(false);
        watcher.confirm.mockReturnValue(of(false));
        TestBed.configureTestingModule({
            providers: [{ provide: AuthService, useValue: auth }, { provide: ConsoleWatcher, useValue: watcher }],
        });
    });

    for (const [name, guard] of [
        ['route', signedInOrPublicLinkGuard], ['child route', signedInOrPublicLinkChildGuard],
    ] as const) {
        it(`keeps a signed-in user out of a ${name} the check refuses`, () => {
            const state = { url: '/s3-explorer' } as RouterStateSnapshot;
            let allowed: boolean | undefined;
            (TestBed.runInInjectionContext(() => guard({} as ActivatedRouteSnapshot, state)) as Observable<boolean>)
                .subscribe(v => allowed = v);

            expect(allowed).toBe(false);
            expect(watcher.confirm).toHaveBeenCalledWith('/s3-explorer');
        });
    }
});

describe('signedInOrPublicLinkChildGuard', () => {
    let auth: MockedObject<AuthService>;

    beforeEach(() => {
        auth = spyObj<AuthService>('AuthService', ['isUserLoggedIn', 'isSignInConfirmed', 'login']);
        auth.isUserLoggedIn.mockReturnValue(of(false));
        auth.isSignInConfirmed.mockReturnValue(false);
        TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: auth }] });
    });

    const run = (url: string) => TestBed.runInInjectionContext(() => signedInOrPublicLinkChildGuard({} as ActivatedRouteSnapshot, { url } as RouterStateSnapshot));

    it('sends a signed-out visitor leaving a public link to sign in, back to where they were going', () => {
        let allowed: boolean | undefined;
        (run('/my-profile') as Observable<boolean>).subscribe(v => allowed = v);

        expect(allowed).toBe(false);
        expect(auth.login).toHaveBeenCalledWith('/my-profile', 'forced');
        expect(run('/p/svpl_abc')).toBe(true);
    });

    it('costs a session already confirmed signed in no request', () => {
        auth.isSignInConfirmed.mockReturnValue(true);

        expect(run('/s3-explorer')).toBe(true);
        expect(auth.isUserLoggedIn).not.toHaveBeenCalled();
    });
});
