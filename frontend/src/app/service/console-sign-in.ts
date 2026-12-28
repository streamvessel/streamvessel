import { InjectionToken } from '@angular/core';

/** The `signInError` the sign-in page shows when the console's user could not be confirmed (`ConsoleWatcher`). */
export const CONSOLE_NOT_CONFIRMED = 'ConsoleNotConfirmed';

/** The tab's record of a sign-in started through a provider's console. */
export interface StartedConsoleSignIn {
    /** A sign-in completed: the next visit to the sign-in page may start one. */
    clear(): void;
}

/**
 * Cleared by `RoutingService` once a sign-in lands. This default keeps no record; `EeModule` binds
 * the one that stops the console sign-in from going round in a loop.
 */
export const CONSOLE_SIGN_IN_ATTEMPT = new InjectionToken<StartedConsoleSignIn>('CONSOLE_SIGN_IN_ATTEMPT', {
    providedIn: 'root',
    factory: () => ({ clear: () => undefined }),
});
