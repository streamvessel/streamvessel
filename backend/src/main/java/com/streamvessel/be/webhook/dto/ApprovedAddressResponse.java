package com.streamvessel.be.webhook.dto;

import java.time.Instant;
import java.util.UUID;

/**
 * A host the user approved for sending.
 *
 * @param host                lowercased, port included when not 443
 * @param automations         how many of the user's automations send here
 * @param inactiveAutomations of those, how many are {@code paused} or {@code disabled}
 */
public record ApprovedAddressResponse(
        UUID id, String host, Instant approvedAt, long automations, long inactiveAutomations) {}
