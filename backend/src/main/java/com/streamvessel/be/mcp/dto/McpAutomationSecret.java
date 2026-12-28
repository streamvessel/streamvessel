package com.streamvessel.be.mcp.dto;

import java.time.Instant;

/** A signing secret, revealed or rotated; after a rotation the old one signs until {@code previousSecretValidUntil}. */
public record McpAutomationSecret(String secret, Instant previousSecretValidUntil) {}
