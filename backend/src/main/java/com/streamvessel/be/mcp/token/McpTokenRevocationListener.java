package com.streamvessel.be.mcp.token;

import java.util.UUID;

/**
 * Called inside the revoking transaction when a token or OAuth grant is revoked, so whatever the
 * token set up ends with it. Expiry fires no event, so a listener must also sweep for it.
 */
public interface McpTokenRevocationListener {

    void revoked(UUID tokenId);
}
