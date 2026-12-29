package com.streamvessel.be.mcp.token;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** The old tiers are shorthands now: each stands for a set of file permissions, and nothing more. */
class McpScopeTest {

    @Test
    void readIsListAndOpen() {
        assertThat(McpScope.READ.filePermissions())
                .isEqualTo(FilePermissions.of(FilePermission.LIST, FilePermission.OPEN));
    }

    @Test
    void writeIsListOpenAndWrite() {
        assertThat(McpScope.WRITE.filePermissions())
                .isEqualTo(FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE));
    }

    @Test
    void fullIsAllFour() {
        assertThat(McpScope.FULL.filePermissions()).isEqualTo(FilePermissions.ON_CURRENT_FILE);
    }

    @Test
    void theOAuthShorthandsKeepTheirNames() {
        assertThat(McpScope.READ.oauthScope()).isEqualTo("mcp:read");
        assertThat(McpScope.fromOAuthScope("mcp:full")).isEqualTo(McpScope.FULL);
        assertThat(McpScope.fromOAuthScope("files:read")).isNull();
    }
}
