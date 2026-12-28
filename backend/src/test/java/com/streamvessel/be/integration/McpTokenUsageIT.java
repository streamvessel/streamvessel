package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.streamvessel.be.mcp.token.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

/**
 * {@code verify} against real Postgres, on a pool that holds <b>one</b> connection.
 *
 * <p>Two things need a real database. The {@code last_used_at} write is silently discarded by a
 * read-only transaction, which a mocked repository cannot show. And a {@code verify} that opened
 * its own transaction around the recorder's {@code REQUIRES_NEW} would hold connection #1 while
 * waiting for #2 — a deadlock at {@code maximum-pool-size} concurrent calls, and at a single call
 * here. The short connection timeout keeps that failure a second rather than the 30s default.
 */
@SpringBootTest(
        properties = {"spring.datasource.hikari.maximum-pool-size=1", "spring.datasource.hikari.connection-timeout=1000"
        })
@ActiveProfiles("flyway-it")
class McpTokenUsageIT extends AbstractPostgresIT {

    @Autowired
    private McpTokenService mcpTokenService;

    @Autowired
    private McpAccessTokenRepository repository;

    @Test
    void verifyPersistsLastUsedAt() {
        MintedToken minted = mcpTokenService.mint(1L, "it", McpScope.READ.filePermissions(), null);
        assertThat(minted.token().getLastUsedAt()).isNull();

        mcpTokenService.verify(minted.plaintext());

        assertThat(repository.findById(minted.token().getId()).orElseThrow().getLastUsedAt())
                .isNotNull();
    }

    /** A fresh token has a null {@code lastUsedAt}, so the very first call takes the write path —
     *  which is a newly configured client's whole opening burst. */
    @Test
    void verifyNeverHoldsTwoPooledConnectionsAtOnce() {
        MintedToken minted = mcpTokenService.mint(2L, "pool", McpScope.READ.filePermissions(), null);

        assertThatCode(() -> mcpTokenService.verify(minted.plaintext())).doesNotThrowAnyException();

        assertThat(repository.findById(minted.token().getId()).orElseThrow().getLastUsedAt())
                .isNotNull();
    }
}
