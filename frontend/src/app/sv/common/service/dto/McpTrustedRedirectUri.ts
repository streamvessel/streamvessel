/** Mirrors the server's TrustedRedirectUriController.TrustedRedirectUriDto: a redirect URI the user trusts. */
export interface McpTrustedRedirectUri {
    id: string;
    /** Compared exactly against the redirect an app's sign-in names. */
    uri: string;
    /** The URI's host, which is what the page shows first. */
    host: string;
    createdAt: string;
}
