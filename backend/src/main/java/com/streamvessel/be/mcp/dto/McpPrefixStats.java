package com.streamvessel.be.mcp.dto;

/**
 * What stat_prefix measured. No separate scanned count: every key it examined is counted, so
 * {@code objects} is that number.
 *
 * @param objects    keys under the prefix.
 * @param totalBytes their sizes added up.
 * @param newest     the most recently modified, or null when the prefix is empty.
 * @param largest    the biggest, or null when the prefix is empty.
 * @param truncated  the ceiling was reached, so every figure here is a floor rather than a total.
 * @param note       plain-language summary the model should relay verbatim.
 */
public record McpPrefixStats(
        int objects, long totalBytes, McpObjectEntry newest, McpObjectEntry largest, boolean truncated, String note) {}
