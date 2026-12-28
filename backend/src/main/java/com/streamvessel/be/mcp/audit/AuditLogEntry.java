package com.streamvessel.be.mcp.audit;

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
 * One thing a tool caller did: who (the caller's kind and token), on whose account, to what, and
 * how it ended. Written only for an account with {@code audit_log_enabled}.
 */
@Entity
@Table(name = "audit_log")
@Getter
@Setter
public class AuditLogEntry {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    /**
     * Who made the tool call. Null for a row no tool call wrote, and for rows from before {@code V056},
     * where a token id means an MCP token.
     */
    @Enumerated(EnumType.STRING)
    @Column(length = 16)
    private CallerKind callerKind;
    /** The token that acted. Null when the caller holds no token. */
    @Column
    private UUID tokenId;
    /** The tool name for an MCP call. */
    @Column(nullable = false, length = 64)
    private String action;

    @Column
    private UUID connectionId;

    @Column(length = 255)
    private String bucket;

    @Column(length = 1024)
    private String objectKey;
    /** Where a copy or move was headed, as {@code bucket/key}. */
    @Column(length = 1300)
    private String target;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private AuditOutcome outcome;

    @Column(nullable = false)
    private int durationMs;

    @Column(nullable = false)
    private Instant createdAt;
}
