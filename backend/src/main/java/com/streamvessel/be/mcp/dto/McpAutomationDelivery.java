package com.streamvessel.be.mcp.dto;

import java.time.Instant;
import java.util.UUID;

/**
 * One delivery to the target.
 *
 * @param eventId the {@code webhook-id} the target logged
 * @param key     null for a test with no file
 */
public record McpAutomationDelivery(
        UUID id,
        String eventId,
        Instant createdAt,
        String key,
        Long size,
        boolean test,
        String status,
        Integer statusCode,
        String reason,
        Long durationMs,
        int attempt,
        int maxAttempts,
        Instant lastAttemptAt,
        Instant nextAttemptAt) {}
