package com.streamvessel.be.mcp.token;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;

class MintedTokenTest {

    /** Records auto-generate toString() over every component; a stray log.debug(minted) must not leak the secret. */
    @Test
    void toStringDoesNotExposeThePlaintextToken() {
        McpAccessToken token = new McpAccessToken();
        token.setUserId(7L);
        token.setFilePermissions(McpScope.READ.filePermissions());
        token.setCreatedAt(Instant.now());
        MintedToken minted = new MintedToken(token, "svmcp_super-secret-plaintext-value");

        assertThat(minted.toString()).doesNotContain(minted.plaintext());
    }
}
