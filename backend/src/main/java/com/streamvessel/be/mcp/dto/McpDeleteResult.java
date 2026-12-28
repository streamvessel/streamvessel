package com.streamvessel.be.mcp.dto;

/**
 * Outcome of delete_prefix.
 *
 * @param deleted   objects the backend took, from its own per-key response.
 * @param failed    objects it refused — they still exist under the prefix.
 * @param truncated the ceiling was reached — objects under the prefix still exist.
 * @param note      plain-language summary the model should relay verbatim.
 */
public record McpDeleteResult(int deleted, int failed, boolean truncated, String note) {}
