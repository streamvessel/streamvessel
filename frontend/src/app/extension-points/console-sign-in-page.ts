import { InjectionToken, Type } from '@angular/core';
import type { Branding } from '../service/server-config/branding';
import type { SignInMode } from '../service/server-config/server-config';

/**
 * What the login page hands the contributed component, one Angular input each. A component that
 * lacks one of them fails when it is drawn, so a contributor declares all four.
 */
export interface ConsoleSignInInputs {
    /** `console-session` or `none`: the two that have no Stream Vessel sign-in. */
    mode: SignInMode;
    branding: Branding | null;
    /** The server sent a failed sign-in back to the login page. */
    failed: boolean;
    /** Why the server refused it (`signInError`), when it said. */
    refusal: string | null;
}

/**
 * The sign-in page of a storage provider's dedicated install, whose users sign in through the
 * provider's console. A loader rather than a component, so the module that provides it keeps the
 * page out of the initial bundle. Unprovided, the login page says this build has no such sign-in
 * (`ConsoleSignInHostComponent`).
 */
export const CONSOLE_SIGN_IN_PAGE = new InjectionToken<() => Promise<Type<unknown>>>('CONSOLE_SIGN_IN_PAGE');
