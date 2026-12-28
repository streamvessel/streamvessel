package com.streamvessel.be.service.storage;

import java.util.Map;

/**
 * What a created object carries. A null header leaves that header unset; a null {@code
 * storageClass} leaves the destination to default it, exactly as every write did before this
 * field existed.
 */
public record ObjectAttributes(
        String contentType,
        String contentEncoding,
        String contentLanguage,
        String cacheControl,
        String contentDisposition,
        Map<String, String> userMetadata,
        String storageClass) {

    /** Nothing set: every header left unset, no user metadata. */
    public static final ObjectAttributes NONE = new ObjectAttributes(null, null, null, null, null, null);

    /** A content type alone, the one header a plain upload carries. */
    public static ObjectAttributes ofContentType(String contentType) {
        return new ObjectAttributes(contentType, null, null, null, null, null);
    }

    /** A blank header is left unset: sent or signed empty, it is one most clients drop. */
    public ObjectAttributes {
        contentType = unlessBlank(contentType);
        contentEncoding = unlessBlank(contentEncoding);
        contentLanguage = unlessBlank(contentLanguage);
        cacheControl = unlessBlank(cacheControl);
        contentDisposition = unlessBlank(contentDisposition);
        userMetadata = userMetadata == null ? Map.of() : userMetadata;
    }

    private static String unlessBlank(String value) {
        return value == null || value.isBlank() ? null : value;
    }

    /**
     * What a write re-creating {@code meta}'s object must carry: a multipart upload starts bare, so
     * every header a {@code CopyObject} would have kept is named here once. {@code carryStorageClass}
     * only when the destination is the same provider.
     */
    public static ObjectAttributes of(ObjectMeta meta, boolean carryStorageClass) {
        return new ObjectAttributes(
                meta.contentType(),
                meta.contentEncoding(),
                meta.contentLanguage(),
                meta.cacheControl(),
                meta.contentDisposition(),
                meta.userMetadata(),
                carryStorageClass ? meta.storageClass() : null);
    }

    /** No storage class preference — every caller but the transfer worker. */
    public ObjectAttributes(
            String contentType,
            String contentEncoding,
            String contentLanguage,
            String cacheControl,
            String contentDisposition,
            Map<String, String> userMetadata) {
        this(contentType, contentEncoding, contentLanguage, cacheControl, contentDisposition, userMetadata, null);
    }
}
