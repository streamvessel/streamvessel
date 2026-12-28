package com.streamvessel.be.ingest.dto;

import com.streamvessel.be.ingest.IngestLimits;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.UUID;

/**
 * @param prefix          the folder under which the agent's own folder is created; empty for the root
 * @param limits          optional, and only ever lowers the deployment's limits
 * @param secretExpiresAt optional expiry of the first secret; none by default
 */
public record CreateLogAgentRequest(
        @NotNull UUID connectionId,
        @NotBlank @Size(max = 255) String bucket,
        @Size(max = 512) String prefix,
        @NotBlank @Size(max = 100) String name,
        IngestLimits limits,
        Instant secretExpiresAt) {}
