package com.streamvessel.be.assistant.versioning.dto;

import java.time.Instant;
import java.util.UUID;

/** A request the owner sees beside the connection's versioning setting, until it is dismissed. */
public record OpenVersioningRequest(UUID id, UUID connectionId, String bucket, String requesterEmail, Instant sentAt) {}
