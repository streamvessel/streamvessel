/** Mirrors the server's McpOAuthClientController.ClientInfo: what the consent page shows about a client. */
export interface McpOAuthClient {
    clientId: string;
    /** Self-declared by whoever registered the client. Never verified, and the page must say so. */
    name: string;
    /** Where approving sends the user. The MCP specification requires the consent screen to show it. */
    redirectHosts: string[];
    /** Every redirect is to this computer, where any local program could be listening. */
    loopbackOnly: boolean;
    /**
     * For a client identified by a metadata document (its client id is that document's URL), the host
     * that publishes it. Unlike the name, the client cannot choose it. Absent or null for a client that
     * registered.
     */
    documentHost?: string | null;
    /** Where this request sends the code; only when asked with the consent state. */
    redirectHost?: string | null;
    /** Why that host may receive it: open to every account, this computer, or trusted by this user. */
    redirectBasis?: 'ALLOWLISTED' | 'LOOPBACK' | 'TRUSTED' | null;
    /** When the user trusted it, for `TRUSTED`. */
    trustedSince?: string | null;
}
