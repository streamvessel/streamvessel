package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.mcp.McpToolException;

/**
 * How much of an object {@code read_object} was asked for, and from where. One value rather than
 * five loose nullable parameters, so the rules about which combinations mean anything sit next to
 * the fields they constrain.
 *
 * @param head    first N lines, or null
 * @param tail    last N lines, or null
 * @param offset  byte to start at, or null. Line sampling and a byte window are exclusive.
 * @param length  bytes to read from {@code offset}, or null for the whole ceiling
 * @param maxBytes per-call ceiling on the answer, or null for the configured one
 */
record ReadOptions(Integer head, Integer tail, Long offset, Integer length, Integer maxBytes) {

    static ReadOptions none() {
        return new ReadOptions(null, null, null, null, null);
    }

    static ReadOptions head(Integer lines) {
        return new ReadOptions(lines, null, null, null, null);
    }

    static ReadOptions tail(Integer lines) {
        return new ReadOptions(null, lines, null, null, null);
    }

    static ReadOptions range(Long offset, Integer length) {
        return new ReadOptions(null, null, offset, length, null);
    }

    boolean byLine() {
        return head != null || tail != null;
    }

    boolean byRange() {
        return offset != null || length != null;
    }

    /** The offset a byte window starts at; a bare {@code length} reads from the beginning. */
    long from() {
        return offset == null ? 0L : offset;
    }

    void validate() {
        if (head != null && tail != null) {
            throw new McpToolException("Pass either head or tail, not both.");
        }
        if (byLine() && byRange()) {
            throw new McpToolException("Pass either head/tail or offset/length, not both: one "
                    + "samples whole lines and the other reads a raw byte window.");
        }
        requirePositive("head", head);
        requirePositive("tail", tail);
        requirePositive("length", length);
        if (offset != null && offset < 0) {
            throw new McpToolException("offset must be 0 or more.");
        }
    }

    private static void requirePositive(String name, Integer value) {
        if (value != null && value < 1) {
            throw new McpToolException("%s must be at least 1.".formatted(name));
        }
    }
}
