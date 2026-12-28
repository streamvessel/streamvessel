export abstract class HostPermissions {
    /** True if all the given match-pattern origins are already granted. */
    abstract contains(origins: string[]): Promise<boolean>;
    /** Prompt for the origins. Resolves true if granted. MUST be called from a user gesture. */
    abstract request(origins: string[]): Promise<boolean>;
    /**
     * Give the origins back. No gesture needed — Chrome prompts to GRANT, never to revoke.
     *
     * Resolves false where there was nothing to give back, which is the ordinary answer on
     * every target but the extension, and also what Chrome says for an origin covered by a
     * REQUIRED permission rather than an optional one. Callers treat it as information, not
     * failure: nothing a user did has gone wrong when an origin turns out to be permanent.
     */
    abstract remove(origins: string[]): Promise<boolean>;
}
