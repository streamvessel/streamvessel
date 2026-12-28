package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * Where a change came from. Stage 1 has only a folder check and a test; stage 2 adds the write
 * paths (web, MCP, API, transfer, archive).
 */
public enum EventSource {
    @JsonProperty("scan")
    SCAN,
    @JsonProperty("test")
    TEST
}
