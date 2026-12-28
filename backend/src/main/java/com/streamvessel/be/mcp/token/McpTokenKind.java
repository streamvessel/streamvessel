package com.streamvessel.be.mcp.token;

/**
 * How a row in {@code mcp_access_token} is presented. A personal token is a bearer the user minted
 * and pasted into a client; an OAuth grant is a client's connection, reached through the access
 * tokens the authorization server issues for it. Persisted by name.
 */
public enum McpTokenKind {
    PERSONAL,
    OAUTH
}
