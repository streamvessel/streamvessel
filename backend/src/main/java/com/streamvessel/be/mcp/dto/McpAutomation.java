package com.streamvessel.be.mcp.dto;

import java.time.Instant;
import java.util.UUID;

/**
 * {@code AutomationResponse} with its enums as the API's strings, plus a {@code note} for the agent
 * to relay (null when nothing is needed). Never carries the secret or the header value.
 */
public record McpAutomation(
        UUID id,
        String name,
        UUID connectionId,
        String connectionName,
        String bucket,
        String prefix,
        boolean recursive,
        String glob,
        String interval,
        String targetUrl,
        String targetHost,
        int linkMinutes,
        boolean signatureEnabled,
        String headerName,
        String kind,
        String workflowName,
        String status,
        Instant lastCheckedAt,
        Instant nextCheckAt,
        Instant lastSentAt,
        Instant failingSince,
        Integer lastStatusCode,
        long missedEvents,
        Instant previousSecretValidUntil,
        Instant createdAt,
        String createdByType,
        String createdByName,
        String note) {}
