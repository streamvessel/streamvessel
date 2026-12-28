package com.streamvessel.be.webhook.dto;

import java.time.Instant;
import java.util.UUID;

/**
 * One delivery to the target, as the details panel lists it.
 *
 * @param eventId       the payload's {@code id}, the {@code webhook-id} the target logged
 * @param createdAt     when the file was found
 * @param key           null for a test with no file
 * @param size          null for a test with no file
 * @param statusCode    the target's answer to the latest attempt; null when it never answered
 * @param reason        the status's reason, or why nothing answered
 * @param durationMs    how long the latest attempt took
 * @param attempt       the latest attempt, 1 to {@code maxAttempts}
 * @param nextAttemptAt null unless {@code pending}
 */
public record DeliveryResponse(
        UUID id,
        String eventId,
        Instant createdAt,
        String key,
        Long size,
        boolean test,
        DeliveryStatus status,
        Integer statusCode,
        String reason,
        Long durationMs,
        int attempt,
        int maxAttempts,
        Instant lastAttemptAt,
        Instant nextAttemptAt) {}
