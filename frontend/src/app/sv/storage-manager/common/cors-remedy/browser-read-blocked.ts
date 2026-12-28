import { userFacing } from '../../../../service/user-facing-error';
import { StorageRef } from '../connection-scope';

/**
 * The browser refused to read an object straight from a bucket. fetch reports a CORS
 * refusal, a network failure, an http endpoint and a ranged read of a compressed object alike, as
 * a bare TypeError, so this names no cause: it carries what the remedy needs to find one. Web only.
 */
export class BrowserReadBlocked extends Error {
    override readonly name = 'BrowserReadBlocked';

    constructor(readonly scope: StorageRef,
                readonly key: string,
                /** The link that was refused, which the probe tries again. */
                readonly link: string | undefined,
                /** A ranged read, which a compressed object (Content-Encoding) fails in the browser. */
                readonly ranged = false,
                options?: { cause?: unknown }) {
        super(BROWSER_READ_BLOCKED_MESSAGE, options);
        userFacing(this);
    }

    get connectionId(): string { return this.scope.connectionId; }
    get bucket(): string { return this.scope.rootId; }
}

/** Shown where no remedy is: the packaged apps, and places not wired to `<app-cors-remedy>`. */
export const BROWSER_READ_BLOCKED_MESSAGE = 'The browser couldn\'t read this file, most likely because the bucket\'s '
    + 'CORS rules are missing. Edit the connection and press Apply CORS (or ask the bucket\'s owner to), then try again.';

/** The BrowserReadBlocked behind an error, following a few `cause` links, or undefined. */
export function browserReadBlocked(error: unknown): BrowserReadBlocked | undefined {
    let current = error;
    for (let depth = 0; depth < 5 && current; depth++) {
        if (current instanceof BrowserReadBlocked) { return current; }
        current = (current as { cause?: unknown })?.cause;
    }
    return undefined;
}
