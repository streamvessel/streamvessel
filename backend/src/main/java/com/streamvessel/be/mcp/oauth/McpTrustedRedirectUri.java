package com.streamvessel.be.mcp.oauth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * A redirect URI one user trusts for their own MCP OAuth sign-ins, beyond the server-wide
 * allowlist. Written only from that user's web session; see {@link TrustedRedirectUris}.
 */
@Entity
@Table(name = "mcp_trusted_redirect_uri")
@Getter
@Setter
public class McpTrustedRedirectUri {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    /** Compared exactly against a request's redirect_uri, as the user entered it. */
    @Column(nullable = false, columnDefinition = "text")
    private String uri;

    @Column(nullable = false)
    private Instant createdAt;
}
