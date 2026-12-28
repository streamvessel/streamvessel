package com.streamvessel.be.service.storage;

import java.time.Instant;

/**
 * One entry in a key's history: a version, or a delete marker, which has no size, ETag or storage
 * class. {@code versionId} is the literal {@code "null"} for an object written while the bucket was
 * not versioning.
 *
 * @param latest whether this entry is what the key shows now; a latest delete marker means the file
 *     is deleted
 */
public record ObjectVersion(
        String key,
        String versionId,
        boolean latest,
        boolean deleteMarker,
        Long size,
        Instant lastModified,
        String eTag,
        String storageClass) {}
