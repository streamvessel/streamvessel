package com.streamvessel.be.ingest.dto;

import com.streamvessel.be.ingest.IngestLimits;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * @param folder {@code <prefix><agentId>/} inside {@code bucket} — where "View logs" opens
 */
public record LogAgentDto(
        UUID id,
        String clientId,
        UUID connectionId,
        String bucket,
        String prefix,
        String folder,
        String name,
        IngestLimits limits,
        Instant createdAt,
        Instant revokedAt,
        List<LogAgentSecretDto> secrets,
        List<LogAgentInstanceDto> instances) {}
