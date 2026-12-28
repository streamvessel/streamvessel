package com.streamvessel.be.mcp.token;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * What an OAuth grant row needs from the authorization server, which owns the tables behind it. Only
 * the server role has one: elsewhere an OAuth access token never verifies.
 */
public interface McpOAuthGrants {

    /** The grant a hashed OAuth access token belongs to, while that token is live. */
    Optional<McpAccessToken> grantOfAccessToken(String hash, Instant now);

    /** Forgets every token a revoked grant's client holds, so nothing of it outlives the grant. */
    void forget(UUID grantId);
}
