package com.streamvessel.be.mcp.suggestion;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * The place a user last picked to share with an AI app, offered first on the consent screen. Empty
 * bucket and key prefix as in a token's scope row.
 */
@Entity
@Table(name = "mcp_suggested_place")
@Getter
@Setter
public class SuggestedPlace {

    @Id
    @Column(nullable = false, updatable = false)
    private Long userId;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false, length = 255)
    private String bucket = "";

    @Column(nullable = false, length = 1024)
    private String keyPrefix = "";

    @Column(nullable = false)
    private Instant expiresAt;
}
