package com.streamvessel.be.mcp.dto;

import java.time.Instant;

public record McpObjectEntry(String key, Long size, Instant lastModified) {}
