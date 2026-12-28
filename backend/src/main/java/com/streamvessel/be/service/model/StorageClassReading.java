package com.streamvessel.be.service.model;

import com.streamvessel.be.service.storage.ObjectMeta;

/**
 * One object's storage class and where it was read from. {@code storageClass} is null exactly when
 * {@code reportedBy} is {@link Source#NOT_REPORTED} or {@link Source#LISTING_REFUSED}.
 *
 * @param head the HEAD the reading began with: the revision a change is pinned to
 */
public record StorageClassReading(String storageClass, Source reportedBy, ObjectMeta head) {

    public enum Source {
        /** The object's own headers, from a HEAD. */
        OBJECT_HEADERS,
        /** A listing of the bucket, because the HEAD named no class. */
        BUCKET_LISTING,
        /** The headers named none, and the provider refused the listing (403, or not supported). */
        LISTING_REFUSED,
        /** Neither the headers nor a listing named one. */
        NOT_REPORTED
    }
}
