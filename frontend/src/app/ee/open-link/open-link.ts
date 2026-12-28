import { InjectionToken } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ConsoleSignInAttempt, tabStorage } from '../console-sign-in/console-sign-in';

/** Why `/open` could not open its bucket. */
export type OpenLinkFailureKind =
    /** The link names no bucket, or the server says the name is no bucket name (`InvalidBucketName`). */
    | 'invalid-bucket'
    /** The user did not sign in through the provider, so has no provider connection (`NoFederatedConnection`). */
    | 'no-federated'
    /** The provider has no such bucket for this user (`NoSuchBucket`). */
    | 'no-such-bucket'
    /** The provider refused this user a listing of the link's folder, or of the bucket (`AccessDenied`). */
    | 'access-denied'
    /** The server could not get keys for the connection (`FederatedKeysUnavailable`). */
    | 'keys-unavailable'
    /** The provider sign-in expired; signing in through the provider again fixes it (`FederatedSignInRequired`). */
    | 'sign-in-required'
    /** The provider disabled the user or took their policy away; signing in cannot fix it (`FederatedAccessRevoked`). */
    | 'access-revoked'
    /** This server is not a provider's dedicated install: it has no such route. */
    | 'not-dedicated'
    /** The connection the server named is not among the user's connections. */
    | 'connection-gone'
    /** The user went to sign in for this link and came back still refused (401): not sent again. */
    | 'sign-in-failed'
    /** Anything else: the server's own message where it sent one. */
    | 'failed';

export interface OpenLinkFailure {
    kind: OpenLinkFailureKind;
    /** What the provider itself said, for `no-such-bucket` and `access-denied`. */
    providerMessage?: string | null;
    /** The server's message, for `failed`. */
    message?: string | null;
}

/** What `/open` reads from its link. */
export interface OpenLink {
    bucket: string;
    /** A folder id: no leading slash, slash-terminated, or empty for the bucket's root. */
    folder: string;
}

/**
 * The link's `prefix` as the explorer's folder id. A leading `/` names a different key, so it is
 * dropped; the folder id is slash-terminated, as `FolderOpener` takes it.
 */
export function folderOf(prefix: string | null): string {
    const path = (prefix ?? '').replace(/^\/+/, '');
    return !path || path.endsWith('/') ? path : path + '/';
}

/**
 * Reads a refused resolve (the server's `POST /api/s3/connections/federated/resolve`) by its top-level
 * `errorCode`, never its status nor a field error's code (a provider's own `AccessDenied` there is
 * bad keys, not this user's folder): `NoFederatedConnection`, `NoSuchBucket` and a server with
 * no such route all answer 404. The resolve trades keys, so it gives the federated refusals
 * too. A 401 is not a failure here: it is the sign-in, and the caller handles it first.
 */
export function openLinkFailure(error: unknown): OpenLinkFailure {
    if (!(error instanceof HttpErrorResponse)) {
        return { kind: 'failed' };
    }
    const body = error.error && typeof error.error === 'object' ? error.error : {};
    const providerMessage = textOf(body.provider?.message);
    switch (body.errorCode) {
        case 'InvalidBucketName':
            return { kind: 'invalid-bucket' };
        case 'NoFederatedConnection':
            return { kind: 'no-federated' };
        case 'NoSuchBucket':
            return { kind: 'no-such-bucket', providerMessage };
        case 'AccessDenied':
            return { kind: 'access-denied', providerMessage };
        case 'FederatedKeysUnavailable':
            return { kind: 'keys-unavailable' };
        case 'FederatedSignInRequired':
            return { kind: 'sign-in-required' };
        case 'FederatedAccessRevoked':
            return { kind: 'access-revoked' };
    }
    if (error.status === 404 && body.error === 'not_found') {
        return { kind: 'not-dedicated' };
    }
    return { kind: 'failed', message: textOf(body.message) };
}

function textOf(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The tab's record of the sign-in `/open` started after a 401, kept apart from the console page's.
 * A 401 normally means the session ended, and the page sends the user to sign in and back. One more
 * within the minute means that sign-in did not take (the server says signed in to one check and 401
 * to the resolve), and sending the user round again would loop: the page says so instead. A token so
 * specs can give their own.
 */
export const OPEN_LINK_SIGN_IN = new InjectionToken<ConsoleSignInAttempt>('OPEN_LINK_SIGN_IN', {
    providedIn: 'root',
    factory: () => new ConsoleSignInAttempt(tabStorage(), Date.now, 'open_link_sign_in_started_at'),
});

const LINK_KEY = 'open_link_url';

/**
 * The link `/open` last arrived on, for the tab: a reload of the erased page normally finds it in
 * the history entry's state, but a signed-out reload goes through sign-in first and comes back to
 * a new entry. Forgotten once the bucket opens. Nothing kept where the tab keeps nothing.
 */
export const keptLinkUrl = {
    read(): string | null {
        try {
            return tabStorage()?.getItem(LINK_KEY) ?? null;
        } catch {
            return null;
        }
    },
    write(url: string): void {
        try {
            tabStorage()?.setItem(LINK_KEY, url);
        } catch { /* storage refused: the history state alone */ }
    },
    clear(): void {
        try {
            tabStorage()?.removeItem(LINK_KEY);
        } catch { /* nothing kept */ }
    },
};
