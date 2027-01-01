package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * What an undelete did, per file.
 *
 * @param restored brought back
 * @param nothingToRestore deleted, but no version is left under the deletion, so nothing changed
 * @param notDeleted the file exists now, so nothing changed
 * @param archived still deleted: the newest version is in Azure's Archive tier, which cannot be copied back
 * @param nextKeyMarker with a prefix, where the next call starts; null when the prefix is done
 */
public record McpUndeleteResult(
        List<String> restored,
        List<String> nothingToRestore,
        List<String> notDeleted,
        List<String> archived,
        String nextKeyMarker,
        String note) {}
