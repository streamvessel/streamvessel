package com.streamvessel.be.publiclink.dto;

import java.time.Instant;
import java.util.UUID;

/**
 * A link as its owner sees it; {@code token} is what goes into the shareable URL. {@code addedCount}
 * is how many people added it to their account; who they are is on the owner's shares listing.
 */
public record PublicLinkDto(
        UUID id,
        UUID connectionId,
        String bucket,
        String key,
        boolean folder,
        String token,
        boolean passwordProtected,
        Instant createdAt,
        Instant expiresAt,
        long addedCount) {}
