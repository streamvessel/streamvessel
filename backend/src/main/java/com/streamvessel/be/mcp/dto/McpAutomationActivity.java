package com.streamvessel.be.mcp.dto;

import java.time.Instant;

/** One change to an automation; {@code actorType} is null when the server acted. */
public record McpAutomationActivity(Instant at, String action, String actorType, String actorName) {}
