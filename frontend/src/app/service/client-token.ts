import { chromeExtension } from './target';

/** The body the server returns from POST /auth/token/otp and POST /auth/token/exchange. */
export interface ClientTokenResponse {
    token: string;
    expiresAt: string;
    user: { email: string };
}

/** What this app keeps in KeyValueStorage. */
export interface StoredToken {
    token: string;
    expiresAt: string;
    email: string;
}

/** One sentence for one grant: both sign-in paths ask for the same origin. */
export const BACKEND_GRANT_REASON = 'Stream Vessel needs access to its own backend to sign you in.';

export function toStoredToken(response: ClientTokenResponse): StoredToken {
    return { token: response.token, expiresAt: response.expiresAt, email: response.user.email };
}

/**
 * The user declined the host grant, so the request was never sent. Distinct from
 * every HttpErrorResponse because the fix is a permission dialog, not a retry.
 */
export class HostGrantDeniedError extends Error {
    constructor(public readonly host: string) {
        super(`Host access to ${host} was not granted`);
        this.name = 'HostGrantDenied';
    }
}

/**
 * The Chrome extension currently carries backend identity as a client token. This is
 * a target capability, not the switch that decides whether login is visible at all.
 */
export function usesClientToken(): boolean {
    return chromeExtension();
}
