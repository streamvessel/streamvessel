package com.streamvessel.be.mcp.dto;

/**
 * What {@code compare_objects} found between two files, or versions of them.
 *
 * @param comparable whether the two were diffed as text; when false, {@code whyNotComparable} says why
 * @param whyNotComparable {@code NOT_TEXT}, {@code TOO_LARGE} or {@code TOO_DIFFERENT}; null when comparable
 * @param identical the bytes are equal, decided only by reading both; null when a side was not read whole
 * @param sameEtag the two ETags are equal: a fact, never a verdict on the content; null when a side has none
 * @param summary the line counts; null when no diff ran
 * @param diff a unified diff, older side first; null when not comparable or asked for the summary only
 * @param truncated whole hunks were left out to keep the answer under its cap
 * @param reason one sentence whenever something was left out or not compared, or null
 */
public record McpObjectComparison(
        McpComparedFile from,
        McpComparedFile to,
        boolean comparable,
        String whyNotComparable,
        Boolean identical,
        Boolean sameEtag,
        McpComparisonSummary summary,
        String diff,
        boolean truncated,
        String reason) {}
