package com.streamvessel.be.mcp.token;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * One place added to or removed from a token after it was made. The place is copied rather than
 * referenced, so the record still names a removed place.
 */
@Entity
@Table(name = "mcp_token_scope_change")
@Getter
@Setter
public class McpTokenScopeChange {

    /** Persisted by name in {@code action}. */
    public enum Action {
        PLACE_ADDED,
        PLACE_REMOVED
    }

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID tokenId;

    @Column(nullable = false)
    private Long changedByUserId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private Action action;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false, length = 255)
    private String bucket;

    @Column(nullable = false, length = 1024)
    private String keyPrefix;

    @Column(nullable = false)
    private Instant changedAt;

    static McpTokenScopeChange of(McpTokenScope place, Action action, Long changedByUserId, Instant changedAt) {
        McpTokenScopeChange change = new McpTokenScopeChange();
        change.setTokenId(place.getTokenId());
        change.setChangedByUserId(changedByUserId);
        change.setAction(action);
        change.setConnectionId(place.getConnectionId());
        change.setBucket(place.getBucket());
        change.setKeyPrefix(place.getKeyPrefix());
        change.setChangedAt(changedAt);
        return change;
    }
}
