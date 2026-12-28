package com.streamvessel.be.mcp.token;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * One place a token may operate: a connection, optionally narrowed to a bucket and a key prefix.
 * A token with no rows reaches everything its owner does, which is what every token minted before
 * this existed is.
 *
 * Carries no permission of its own — the token's one set of file permissions applies to all of its scopes.
 */
@Entity
@Table(name = "mcp_token_scope")
@Getter
@Setter
public class McpTokenScope {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID tokenId;

    @Column(nullable = false)
    private UUID connectionId;
    /** Empty means every bucket the connection reaches. Never null — see the migration header. */
    @Column(nullable = false, length = 255)
    private String bucket = "";
    /** Empty means the whole bucket. Stored with its trailing slash, as share scopes are. */
    @Column(nullable = false, length = 1024)
    private String keyPrefix = "";
}
