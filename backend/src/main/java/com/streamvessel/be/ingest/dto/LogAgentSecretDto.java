package com.streamvessel.be.ingest.dto;

import com.streamvessel.be.ingest.LogAgentSecret;
import java.time.Instant;
import java.util.UUID;

/** Never the value: it is shown once, at creation, and stored only as a hash. */
public record LogAgentSecretDto(UUID id, Instant createdAt, Instant expiresAt, Instant lastUsedAt) {

    public static LogAgentSecretDto from(LogAgentSecret secret) {
        return new LogAgentSecretDto(
                secret.getId(), secret.getCreatedAt(), secret.getExpiresAt(), secret.getLastUsedAt());
    }
}
