package com.streamvessel.be.service.storage;

import java.time.Instant;
import java.util.Date;
import java.util.Map;

/**
 * Object metadata: {@code rawMetadata} are the response/system headers; {@code userMetadata}
 * are the {@code x-amz-meta-*} user entries.
 *
 * <p>The header keys are this package's own spelling, not the SDK's — read the two every caller
 * wants through the accessors below, so a rename is a compile error rather than a silent null.
 *
 * {@code storageClass} is deliberately not in {@code rawMetadata}: that map is round-tripped
 * through the metadata editor as free text, and a storage class written from it would be a
 * transition the user pays for.
 */
public record ObjectMeta(Map<String, Object> rawMetadata, Map<String, String> userMetadata, String storageClass) {

    /** Where {@code rawMetadata} holds the version id, under S3's own header name. */
    public static final String VERSION_ID = "x-amz-version-id";

    /** Byte length, or {@code null} when the backend reported none — a different answer from zero. */
    public Long contentLength() {
        return rawMetadata.get("Content-Length") instanceof Number n ? n.longValue() : null;
    }

    /** Declared content type, falling back to S3's own default when the backend reported none. */
    public String contentType() {
        return String.valueOf(rawMetadata.getOrDefault("Content-Type", "application/octet-stream"));
    }

    /** Declared content encoding, or {@code null} when the backend reported none. */
    public String contentEncoding() {
        return rawMetadata.get("Content-Encoding") instanceof String s ? s : null;
    }

    /** Declared content language, or {@code null} when the backend reported none. */
    public String contentLanguage() {
        return rawMetadata.get("Content-Language") instanceof String s ? s : null;
    }

    /** Declared cache control, or {@code null} when the backend reported none. */
    public String cacheControl() {
        return rawMetadata.get("Cache-Control") instanceof String s ? s : null;
    }

    /** Declared content disposition, or {@code null} when the backend reported none. */
    public String contentDisposition() {
        return rawMetadata.get("Content-Disposition") instanceof String s ? s : null;
    }

    /** The object's current ETag, or {@code null} when the backend reported none. */
    public String eTag() {
        return rawMetadata.get("ETag") instanceof String s ? s : null;
    }

    /** The version this is, or {@code null} where the bucket never versioned and the backend sent none. */
    public String versionId() {
        return rawMetadata.get(VERSION_ID) instanceof String s ? s : null;
    }

    /** When the backend last wrote this object, or {@code null} when it reported none. */
    public Instant lastModified() {
        return rawMetadata.get("Last-Modified") instanceof Date d ? d.toInstant() : null;
    }

    /** The same object asking for another storage class, for a copy that changes it. */
    public ObjectMeta withStorageClass(String newStorageClass) {
        return new ObjectMeta(rawMetadata, userMetadata, newStorageClass);
    }
}
