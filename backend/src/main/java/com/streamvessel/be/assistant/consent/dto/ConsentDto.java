package com.streamvessel.be.assistant.consent.dto;

import com.streamvessel.be.assistant.consent.Consent;
import java.time.Instant;
import java.util.UUID;

public record ConsentDto(UUID id, UUID connectionId, String bucket, Instant createdAt) {

    public static ConsentDto of(Consent consent) {
        return new ConsentDto(consent.getId(), consent.getConnectionId(), consent.getBucket(), consent.getCreatedAt());
    }
}
