package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * Outcome of abort_unfinished_uploads, one entry per upload named.
 *
 * @param aborted entries whose parts are now discarded
 * @param refused entries left alone because they started in the last 24 hours and includeRecent
 *                was not set; still open, still billing
 * @param failed  entries that could not be discarded, each with its reason; still open unless the
 *                reason says the upload was already gone
 * @param note    plain-language summary the model relays verbatim
 */
public record McpAbortOutcomes(List<McpAbortOutcome> outcomes, int aborted, int refused, int failed, String note) {}
