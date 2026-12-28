package com.streamvessel.be.service.storage.azure;

import java.time.Instant;

/**
 * What one relayed link allows: one kind of request to one blob until {@code expiresAt}. A field
 * that does not apply to the action is null.
 *
 * @param blockId the block a {@link Action#PUT_BLOCK} writes
 */
public record AzureRelayTicket(
        Action action,
        String container,
        String blob,
        Instant expiresAt,
        String contentDisposition,
        String contentType,
        String blockId) {

    public enum Action {
        GET,
        PUT,
        /** A PUT refused when the blob exists. */
        CREATE,
        PUT_BLOCK
    }
}
