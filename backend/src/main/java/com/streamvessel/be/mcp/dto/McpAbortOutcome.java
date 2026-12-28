package com.streamvessel.be.mcp.dto;

/**
 * What happened to one entry of abort_unfinished_uploads.
 *
 * @param status one of {@link #ABORTED}, {@link #REFUSED}, {@link #FAILED}
 * @param reason why, for a refusal or a failure; null for an abort that went through
 */
public record McpAbortOutcome(String key, String uploadId, String status, String reason) {

    public static final String ABORTED = "aborted";
    public static final String REFUSED = "refused";
    public static final String FAILED = "failed";
}
