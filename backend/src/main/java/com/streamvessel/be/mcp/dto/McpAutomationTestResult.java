package com.streamvessel.be.mcp.dto;

/**
 * What the target answered to a test.
 *
 * @param key the file sent; null when nothing matched and an {@code automation.test} event went
 */
public record McpAutomationTestResult(
        String key, Integer statusCode, String reason, long durationMs, boolean delivered) {}
