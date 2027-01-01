package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * The size of a diff.
 *
 * @param hunksShown how many of the {@code hunks} the diff text holds; fewer when it was truncated
 * @param onlyDiffersIn when the texts are the same but for {@code LINE_ENDINGS}, {@code
 *     TRAILING_NEWLINE} or {@code BOM}, which of them; else null
 */
public record McpComparisonSummary(
        int fromLines,
        int toLines,
        int linesAdded,
        int linesRemoved,
        int hunks,
        int hunksShown,
        List<String> onlyDiffersIn) {}
