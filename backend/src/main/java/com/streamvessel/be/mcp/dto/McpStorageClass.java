package com.streamvessel.be.mcp.dto;

/**
 * Result of get_storage_class. {@code reportedBy} says where the class was read:
 * {@code OBJECT_HEADERS} or {@code BUCKET_LISTING}; or {@code LISTING_REFUSED} or {@code NOT_REPORTED},
 * when {@code storageClass} is null and {@code note} says why it cannot be known from here.
 */
public record McpStorageClass(String key, String storageClass, String reportedBy, String note) {}
