package com.streamvessel.be.mcp.dto;

/**
 * Outcome of delete_objects.
 *
 * @param accepted keys the provider took. Deliberately not {@link McpDeleteResult#deleted()}: these
 *                 keys came from the caller rather than from a listing, and S3 accepts a delete for
 *                 a key that never existed exactly as it accepts a real one — so this is a count of
 *                 requests taken, not of objects removed.
 * @param refused  keys it would not delete. They still exist.
 * @param note     plain-language summary the model should relay verbatim.
 */
public record McpBatchDeleteResult(int accepted, int refused, String note) {}
