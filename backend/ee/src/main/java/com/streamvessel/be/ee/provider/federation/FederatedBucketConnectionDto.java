package com.streamvessel.be.ee.provider.federation;

import java.util.UUID;

/** The federated connection a bucket from the provider's console opens on. */
public record FederatedBucketConnectionDto(UUID connectionId) {}
