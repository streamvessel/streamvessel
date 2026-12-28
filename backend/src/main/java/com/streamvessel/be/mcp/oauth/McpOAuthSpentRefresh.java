package com.streamvessel.be.mcp.oauth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.NoArgsConstructor;

/** A refresh token a connection rotated away from, kept so presenting it again is caught. See V026. */
@Entity
@Table(name = "mcp_oauth_spent_refresh")
@Getter
@NoArgsConstructor
@AllArgsConstructor
class McpOAuthSpentRefresh {

    @Id
    @Column(nullable = false, updatable = false, length = 64)
    private String hash;

    @Column(nullable = false)
    private UUID grantId;

    /** When the token would have expired unused; past this it is no use to anyone. */
    @Column(nullable = false)
    private Instant expiresAt;
}
