package com.streamvessel.be.mcp.suggestion.dto;

import com.streamvessel.be.mcp.suggestion.SuggestedPlace;
import java.time.Instant;
import java.util.UUID;

/** The suggested place in a token scope's shape, plus when it stops being offered. */
public record SuggestedPlaceDto(UUID connectionId, String bucket, String keyPrefix, Instant expiresAt) {

    public static SuggestedPlaceDto from(SuggestedPlace place) {
        return new SuggestedPlaceDto(
                place.getConnectionId(),
                place.getBucket().isEmpty() ? null : place.getBucket(),
                place.getKeyPrefix().isEmpty() ? null : place.getKeyPrefix(),
                place.getExpiresAt());
    }
}
