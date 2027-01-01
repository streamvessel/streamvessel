package com.streamvessel.be.service.comparison;

/**
 * How to diff and show two texts; see {@link TextDiffRequest} for each field.
 */
public record ComparisonSettings(
        String fromLabel,
        String toLabel,
        boolean ignoreWhitespace,
        int context,
        int maxDiffBytes,
        boolean summaryOnly) {}
