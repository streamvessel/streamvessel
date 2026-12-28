/** What GitHub hands back to show the user while they confirm on github.com. */
export interface DeviceCode {
    /** Shown to the user. GitHub formats it with a dash; render it verbatim. */
    userCode: string;
    /** Where the user types the code. Opened in a new tab, never framed. */
    verificationUri: string;
    /** Our half of the exchange. Never shown. */
    deviceCode: string;
    intervalMs: number;
    expiresInMs: number;
}

/**
 * A GitHub App issues expiring tokens unless its owner turns that off, and the two
 * refresh fields arrive only when it does. Carried rather than dropped so a caller can
 * tell which kind it holds without repeating the sign-in to find out.
 */
export interface GitHubToken {
    accessToken: string;
    expiresInMs?: number;
    refreshToken?: string;
    refreshTokenExpiresInMs?: number;
}

/** The user pressed Cancel on github.com. Callers show no error for it. */
export class AuthorizationDeclined extends Error {
}

/** The code aged out before the user confirmed. Callers offer a fresh one. */
export class DeviceCodeExpired extends Error {
}
