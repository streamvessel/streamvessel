package com.streamvessel.be.service.account;

import java.util.UUID;

/**
 * Published inside the transaction that deletes a connection, so a feature hanging state off the
 * connection can clean it up atomically without the connection service knowing the feature.
 */
public record ConnectionDeletedEvent(Long userId, UUID connectionId) {}
