import { Injectable } from '@angular/core';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { GitHubToken } from './github-device-code';

import { TOKEN_PREFIX } from '../../service/credentials-storage.service';

const PREFIX = TOKEN_PREFIX;

/** The repository read needs a token, and a token is filed under a connection id that
 *  does not exist until Save. A pending id breaks the circle. It is per dialog, not
 *  shared: the extension opens a tab per toolbar click, and one shared key would let
 *  either attempt read the other's account and save it under its own token. */
export const PENDING_PREFIX = 'github-pending-';

/** Longer than any sign-in anyone is still watching. */
const PENDING_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** No usable token for this connection: never signed in, or GitHub refused the one held. */
export class GitHubNotSignedIn extends Error {
    constructor() {
        super('This GitHub connection is not signed in');
        this.name = 'GitHubNotSignedIn';
    }
}

/**
 * What survives a reload. GitHub sends durations, which mean nothing once the moment
 * they were measured from is gone, so they are anchored before being written.
 */
export interface StoredGitHubToken {
    accessToken: string;
    expiresAt?: number;
    refreshToken?: string;
    refreshTokenExpiresAt?: number;
    /** Only on a pending sign-in, and the only thing that can date one. */
    pendingSince?: number;
}

/**
 * Kept out of the connection record on purpose: a record that travels — to the account,
 * into an export — must not be able to carry the credential with it.
 */
@Injectable({ providedIn: 'root' })
export class GitHubTokenStore {

    constructor(private storage: KeyValueStorage) {
    }

    put(connectionId: string, token: GitHubToken): Promise<void> {
        return this.write(connectionId, token);
    }

    /** A sign-in that has no connection to belong to yet. Dated, so one whose dialog was
     *  killed with the tab can be told from one still on screen. */
    putPending(pendingId: string, token: GitHubToken): Promise<void> {
        return this.write(pendingId, token, Date.now());
    }

    /** Drops every pending sign-in old enough that no dialog can still be showing it.
     *  An undated one predates `putPending`, so no live dialog can own it either. */
    async sweepPending(): Promise<void> {
        const held = await this.storage.getAllWithPrefix(PREFIX + PENDING_PREFIX);
        const cutoff = Date.now() - PENDING_MAX_AGE_MS;
        for (const [key, value] of Object.entries(held)) {
            const since = (value as StoredGitHubToken)?.pendingSince;
            if (since === undefined || since < cutoff) {
                await this.storage.remove(key);
            }
        }
    }

    private write(connectionId: string, token: GitHubToken, pendingSince?: number): Promise<void> {
        const now = Date.now();
        const stored: StoredGitHubToken = { accessToken: token.accessToken };
        if (pendingSince !== undefined) {
            stored.pendingSince = pendingSince;
        }
        // Written only when GitHub sent them: the store cannot hold undefined.
        if (token.expiresInMs !== undefined) {
            stored.expiresAt = now + token.expiresInMs;
        }
        if (token.refreshToken !== undefined) {
            stored.refreshToken = token.refreshToken;
        }
        if (token.refreshTokenExpiresInMs !== undefined) {
            stored.refreshTokenExpiresAt = now + token.refreshTokenExpiresInMs;
        }
        return this.storage.set(PREFIX + connectionId, stored);
    }

    async get(connectionId: string): Promise<StoredGitHubToken | null> {
        return await this.storage.get<StoredGitHubToken>(PREFIX + connectionId) ?? null;
    }

    remove(connectionId: string): Promise<void> {
        return this.storage.remove(PREFIX + connectionId);
    }
}
