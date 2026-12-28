package com.streamvessel.be.mcp.audit.dto;

import com.streamvessel.be.mcp.audit.AuditOutcome;
import com.streamvessel.be.mcp.token.McpTokenKind;
import java.time.Instant;
import java.util.UUID;

/**
 * One row of the log as a reader sees it, with the token's and connection's names resolved.
 *
 * @param tokenName      null when no token wrote the row
 * @param connectionName null when the connection was deleted or is no longer shared with the reader
 * @param target         where a copy or move went, an automation, or a URL: text, never parsed
 */
public record AuditLogEntryDto(
        UUID id,
        Instant createdAt,
        String action,
        AuditOutcome outcome,
        int durationMs,
        UUID tokenId,
        String tokenName,
        McpTokenKind tokenKind,
        boolean tokenRevoked,
        UUID connectionId,
        String connectionName,
        String bucket,
        String objectKey,
        String target) {}
