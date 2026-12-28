package com.streamvessel.be.mcp.dto;

/**
 * Outcome of copy_prefix and move_prefix.
 *
 * @param copied     objects whose copy landed at the destination.
 * @param sourcesKept on a move, sources the provider refused to delete after their copy landed.
 *                    Those objects now exist in both places: nothing was lost, but the move is half
 *                    done for them. Always 0 for a copy.
 * @param truncated  the ceiling was reached — objects under the source prefix were never looked at.
 * @param note       plain-language summary the model should relay verbatim.
 */
public record McpPrefixCopyResult(int copied, int sourcesKept, boolean truncated, String note) {}
