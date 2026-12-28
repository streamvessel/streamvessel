package com.streamvessel.be.ingest.dto;

import java.time.Instant;

/** @param expiresAt optional; none by default */
public record CreateSecretRequest(Instant expiresAt) {}
