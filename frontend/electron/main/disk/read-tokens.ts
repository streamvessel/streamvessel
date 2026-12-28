import { randomBytes } from 'crypto';
import type { TokenLifetime } from '../../shared/disk';

/** The one file a token reads: a root and a canonical id under it. */
export interface TokenFile {
    rootId: string;
    relPath: string;
}

/** A token's file, and what to call once its response has ended. */
export interface TokenUse {
    file: TokenFile;
    ended(): void;
}

interface Held {
    owner: number;
    file: TokenFile;
    lifetime: TokenLifetime;
    /** A one-fetch token whose response is under way: a second request is refused. */
    serving?: boolean;
}

export const SVFILE_SCHEME = 'svfile';
const PREFIX = `${SVFILE_SCHEME}://r/`;

/** Viewer tokens a page may hold; past it the oldest go first. */
export const VIEWER_TOKENS_PER_PAGE = 64;
/** One-fetch tokens a page may hold unspent; past it the oldest go first. */
export const FETCH_TOKENS_PER_PAGE = 256;

/**
 * The capability URLs `svfile:` serves (spec § 5): `svfile://r/<token>`, 128 random bits that name
 * one file, minted for one page. No URL carries a path, since a protocol handler cannot tell which
 * frame asked, and so the token is the gate.
 *
 * Two lifetimes, and no timers: a `fetch` token is revoked when the one response it serves ends,
 * a `viewer` token (an `<img>` or `<video>`, which asks again and again with Range) when its page
 * reloads or goes away. Each page holds at most a cap of each.
 */
export class ReadTokens {

    private readonly held = new Map<string, Held>();

    constructor(private readonly random: () => string = () => randomBytes(16).toString('base64url')) {
    }

    mint(owner: number, file: TokenFile, lifetime: TokenLifetime): string {
        const token = this.random();
        this.held.set(token, { owner, file: { ...file }, lifetime });
        this.trim(owner, lifetime);
        return PREFIX + token;
    }

    /**
     * The file a request's URL names, or undefined for one no token names now. A one-fetch token
     * is taken for that response alone: `ended` revokes it, and until then it serves nothing else.
     */
    use(url: string): TokenUse | undefined {
        const token = url.startsWith(PREFIX) ? url.slice(PREFIX.length) : '';
        const held = token && !/[/?#]/.test(token) ? this.held.get(token) : undefined;
        if (!held || held.serving) return undefined;
        if (held.lifetime === 'viewer') return { file: held.file, ended: () => undefined };
        held.serving = true;
        let once = false;
        return {
            file: held.file,
            ended: () => {
                if (once) return;
                once = true;
                this.held.delete(token);
            },
        };
    }

    /** The page reloaded, navigated or closed: every token it held is gone. */
    pageGone(owner: number): void {
        for (const [token, held] of this.held) {
            if (held.owner === owner) this.held.delete(token);
        }
    }

    /** How many tokens a page holds, for the tests. */
    count(owner: number, lifetime?: TokenLifetime): number {
        return [...this.held.values()].filter(h => h.owner === owner && (!lifetime || h.lifetime === lifetime)).length;
    }

    private trim(owner: number, lifetime: TokenLifetime): void {
        const cap = lifetime === 'viewer' ? VIEWER_TOKENS_PER_PAGE : FETCH_TOKENS_PER_PAGE;
        const mine = [...this.held.entries()].filter(([, h]) => h.owner === owner && h.lifetime === lifetime && !h.serving);
        // A Map iterates in insertion order, so the oldest come first.
        for (const [token] of mine.slice(0, Math.max(0, mine.length - cap))) this.held.delete(token);
    }
}
