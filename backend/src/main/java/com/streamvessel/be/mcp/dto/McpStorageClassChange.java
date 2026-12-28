package com.streamvessel.be.mcp.dto;

/**
 * Result of set_storage_class. {@code storageClass} and {@code reportedBy} are read back after the
 * write, never copied from the request, and both are null when that read failed; {@code note}
 * says the outcome in words.
 */
public record McpStorageClassChange(
        String key,
        String requestedStorageClass,
        String previousStorageClass,
        String storageClass,
        String reportedBy,
        Outcome outcome,
        String note) {

    public enum Outcome {
        CHANGED,
        /** The provider already reported the class asked for, so nothing was written. */
        ALREADY_IN_CLASS,
        /** The copy was accepted, but the provider still reports the old class. */
        PROVIDER_KEPT_CLASS,
        /** The copy was accepted, and the provider reports no class to check it against. */
        NOT_CONFIRMED
    }
}
