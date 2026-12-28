import type { Mock, MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConsoleSignInComponent } from './console-sign-in.component';
import { CONSOLE_SIGN_IN_ATTEMPT } from '../../service/console-sign-in';
import { CONSOLE_SIGN_IN_START, ConsoleSignInAttempt, LEAVE_FOR_CONSOLE } from './console-sign-in';
import { Branding } from '../../service/server-config/branding';
import { SignInMode } from '../../service/server-config/server-config';
import { spyObj } from '../../../testing/spy-obj';

const ACME: Branding = {
    name: 'Acme Cloud', logoUrl: null, primary: null, accent: null, consoleUrl: 'https://console.acme.example/',
};

describe('ConsoleSignInComponent', () => {
    let fixture: ComponentFixture<ConsoleSignInComponent>;
    let startUrl: string | null;
    let assign: Mock;
    let attempt: MockedObject<ConsoleSignInAttempt>;

    beforeEach(() => {
        startUrl = null;
        assign = vi.fn().mockName('leaveFor');
        attempt = spyObj<ConsoleSignInAttempt>('ConsoleSignInAttempt', ['mayStart', 'started', 'clear']);
        attempt.mayStart.mockReturnValue(true);
        attempt.started.mockReturnValue(true);
        TestBed.configureTestingModule({
            imports: [ConsoleSignInComponent],
            providers: [
                { provide: CONSOLE_SIGN_IN_START, useValue: () => startUrl },
                { provide: CONSOLE_SIGN_IN_ATTEMPT, useFactory: () => attempt },
                { provide: LEAVE_FOR_CONSOLE, useFactory: () => assign },
            ],
        });
    });

    function render(mode: SignInMode, branding: Branding | null = ACME, failed = false,
                    refusal: string | null = null): HTMLElement {
        fixture = TestBed.createComponent(ConsoleSignInComponent);
        fixture.componentRef.setInput('mode', mode);
        fixture.componentRef.setInput('branding', branding);
        fixture.componentRef.setInput('failed', failed);
        fixture.componentRef.setInput('refusal', refusal);
        fixture.detectChanges();
        return fixture.nativeElement as HTMLElement;
    }

    function text(host: HTMLElement, testId: string): string | undefined {
        return host.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim();
    }

    it('says the console sign-in is not available until it exists, and goes nowhere', () => {
        const host = render('console-session');

        expect(text(host, 'console-sign-in-title')).toBe('Sign-in isn\'t available yet');
        expect(host.querySelector('h1[data-testid="console-sign-in-title"]')).not.toBeNull();
        expect(host.textContent).toContain('through the Acme Cloud console, which can\'t sign you in here yet.');
        expect(host.querySelector('[data-testid="console-sign-in-back"]')?.getAttribute('href'))
            .toBe('https://console.acme.example/');
        expect(assign).not.toHaveBeenCalled();
        expect(attempt.started).not.toHaveBeenCalled();
    });

    it('says nobody can sign in where the install has no sign-in', () => {
        const host = render('none');

        expect(text(host, 'console-sign-in-title')).toBe('Sign-in isn\'t set up here');
        expect(host.textContent).toContain('Ask Acme Cloud for help');
        expect(assign).not.toHaveBeenCalled();
    });

    it('names no provider and shows no way back when the install gave none', () => {
        const host = render('console-session', null);

        expect(text(host, 'console-sign-in-title')).toBe('Sign-in isn\'t available yet');
        expect(host.textContent).toContain('through your storage provider\'s console,');
        expect(host.querySelector('[data-testid="console-sign-in-back"]')).toBeNull();
    });

    describe('with a console sign-in to start', () => {
        beforeEach(() => {
            startUrl = 'https://app.example/be/console/start';
        });

        it('goes there once', () => {
            render('console-session');

            expect(attempt.started).toHaveBeenCalledTimes(1);
            expect(assign).toHaveBeenCalledExactlyOnceWith('https://app.example/be/console/start');
        });

        it('does not go again when the last start came back without a session; Try again does', () => {
            attempt.mayStart.mockReturnValue(false);
            const host = render('console-session');

            expect(assign).not.toHaveBeenCalled();
            expect(text(host, 'console-sign-in-title')).toBe('Sign in didn\'t complete');

            (host.querySelector('[data-testid="console-sign-in-retry"]') as HTMLButtonElement).click();
            expect(assign).toHaveBeenCalledExactlyOnceWith('https://app.example/be/console/start');
        });

        it('does not go when the server sent a failed sign-in back', () => {
            const host = render('console-session', ACME, true);

            expect(assign).not.toHaveBeenCalled();
            expect(text(host, 'console-sign-in-title')).toBe('Sign in didn\'t complete');
        });

        it('says why the server refused the sign-in, and goes nowhere', () => {
            const host = render('console-session', ACME, true, 'FederatedAccessRevoked');

            expect(assign).not.toHaveBeenCalled();
            expect(text(host, 'console-sign-in-title')).toBe('Sign in didn\'t complete');
            expect(text(host, 'console-sign-in-refusal'))
                .toBe('Your account has no access to storage. Ask Acme Cloud\'s administrator.');
        });

        it.each([
            ['SignInExpired', 'The sign-in took too long, or started in another tab. Try again.'],
            ['NotAConsoleSession', 'Sign in to the Acme Cloud console with your own access key, then try again.'],
            ['NotAConsoleUser', 'This account can\'t use Stream Vessel. Sign in to the console as a user.'],
            ['ProviderUnavailable', 'Acme Cloud didn\'t answer. Try again in a moment.'],
            ['WrongOrigin', 'The console\'s sign-in page isn\'t set up correctly. Ask Acme Cloud for help.'],
        ])('explains %s', (code, advice) => {
            expect(text(render('console-session', ACME, true, code), 'console-sign-in-refusal')).toBe(advice);
        });

        it('falls back to the general message for a reason it does not know', () => {
            const host = render('console-session', ACME, true, 'SomethingNew');

            expect(host.querySelector('[data-testid="console-sign-in-refusal"]')).toBeNull();
            expect(host.textContent).toContain('Acme Cloud couldn\'t sign you in to Stream Vessel.');
        });

        it('waits for a press where the tab cannot keep the attempt', () => {
            attempt.started.mockReturnValue(false);
            const host = render('console-session');

            expect(assign).not.toHaveBeenCalled();
            (host.querySelector('[data-testid="console-sign-in-start"]') as HTMLButtonElement).click();
            expect(assign).toHaveBeenCalledTimes(1);
        });
    });
});
