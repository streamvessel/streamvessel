import type { Mock, MockedObject } from 'vitest';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { EMPTY, Subject } from 'rxjs';
import { AppComponent } from './app.component';
import { AuthService } from './service/auth.service';
import { AuthTokenService } from './service/auth-token.service';
import { KeyValueStorage } from './service/runtime/key-value-storage';
import { FakeKeyValueStorage } from './service/runtime/testing/fake-key-value-storage';
import { StoredToken } from './service/client-token';
import { ServerConfigStateService } from './service/server-config/server-config-state.service';
import { spyObj } from '../testing/spy-obj';

describe('AppComponent', () => {
    let fixture: ComponentFixture<AppComponent>;
    let tokens: AuthTokenService;
    let authService: MockedObject<AuthService>;

    let valid: StoredToken;

    beforeEach(() => {
        // Built per test: at file scope it ages in real time, and an expiry that passes
        // mid-run arms the expiry timer and looks like the session ending on its own.
        valid = {
            token: 'svcs_abc',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            email: 'user@example.com',
        };
        authService = spyObj<AuthService>('AuthService', ['login']);

        TestBed.configureTestingModule({
            declarations: [AppComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: AuthService, useValue: authService },
                { provide: Router, useValue: { url: '/s3-explorer?open=abc', events: EMPTY } },
                MessageService,
            ],
        });

        fixture = TestBed.createComponent(AppComponent);
        tokens = TestBed.inject(AuthTokenService);
        fixture.detectChanges();
    });

    it('sends the user to sign in again when the session ends without them asking', async () => {
        await tokens.store(valid);

        await tokens.invalidate();

        expect(authService.login).toHaveBeenCalledWith('/s3-explorer?open=abc', 'forced');
    });

    it('leaves a deliberate sign-out alone', async () => {
        await tokens.store(valid);

        await tokens.clear();

        expect(authService.login).not.toHaveBeenCalled();
    });

    describe('before the first page draws', () => {
        let events: Subject<unknown>;

        beforeEach(() => {
            TestBed.resetTestingModule();
            events = new Subject();
            TestBed.configureTestingModule({
                declarations: [AppComponent],
                schemas: [NO_ERRORS_SCHEMA],
                providers: [
                    { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                    { provide: AuthService, useValue: authService },
                    { provide: Router, useValue: { url: '/', events } },
                    MessageService,
                ],
            });
            fixture = TestBed.createComponent(AppComponent);
            fixture.detectChanges();
        });

        const shell = () => fixture.nativeElement.querySelector('[data-testid="app-shell"]');

        it("keeps the top bar's outline up until the first navigation ends, then takes it down", () => {
            expect(shell()).not.toBeNull();

            events.next(new NavigationStart(1, '/'));
            fixture.detectChanges();
            expect(shell()).not.toBeNull();

            events.next(new NavigationEnd(1, '/', '/'));
            fixture.detectChanges();
            expect(shell()).toBeNull();
        });
    });

    describe('when the server comes back', () => {
        let router: {
            url: string;
            events: unknown;
            navigateByUrl: Mock;
        };
        let state: ServerConfigStateService;

        beforeEach(() => {
            TestBed.resetTestingModule();
            authService = spyObj<AuthService>('AuthService', ['login', 'recheckSession', 'takeSavedRequestPath', 'clearLoginSource']);
            router = { url: '/login', events: EMPTY, navigateByUrl: vi.fn().mockResolvedValue(true) };
            TestBed.configureTestingModule({
                declarations: [AppComponent],
                schemas: [NO_ERRORS_SCHEMA],
                providers: [
                    { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                    { provide: AuthService, useValue: authService },
                    { provide: Router, useValue: router },
                    MessageService,
                ],
            });
            state = TestBed.inject(ServerConfigStateService);
            state.set({ kind: 'unreachable' });
            fixture = TestBed.createComponent(AppComponent);
            fixture.detectChanges();
        });

        it("shows Can't reach instead of the app while there is nothing to go by", () => {
            expect(fixture.componentInstance.serverUnreachable).toBe(true);
        });

        // The first navigation ran behind the screen; its failed sign-in check sent the user to /login.
        it('asks about the session again and goes back to the page the app was opened on', () => {
            state.set({ kind: 'older' });

            expect(fixture.componentInstance.serverUnreachable).toBe(false);
            expect(authService.recheckSession).toHaveBeenCalled();
            // The held navigation's failed sign-in check left these behind.
            expect(authService.takeSavedRequestPath).toHaveBeenCalled();
            expect(authService.clearLoginSource).toHaveBeenCalled();
            expect(router.navigateByUrl).toHaveBeenCalledWith(location.pathname + location.search + location.hash);
        });

        it('stays put when the app started on a public link, whose first navigation was never held', () => {
            const original = location.href;
            history.replaceState(null, '', '/p/svpl_t');
            try {
                fixture.destroy();
                const onLink = TestBed.createComponent(AppComponent);
                onLink.detectChanges();
                router.navigateByUrl.mockClear();

                state.set({ kind: 'older' });

                expect(router.navigateByUrl).not.toHaveBeenCalled();
            }
            finally {
                history.replaceState(null, '', original);
            }
        });
    });
});
