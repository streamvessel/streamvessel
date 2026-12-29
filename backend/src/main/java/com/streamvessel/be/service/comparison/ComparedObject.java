package com.streamvessel.be.service.comparison;

import java.time.Instant;

/**
 * One side of a comparison: what its HEAD said and, when it fit under the ceiling, its bytes.
 *
 * @param versionId the version compared, or null for the current file
 * @param size      the byte length, or null when the storage reported none and the bytes were not read whole
 * @param bytes     the whole file, or null when it is over the ceiling
 */
public record ComparedObject(
        String bucket,
        String key,
        String versionId,
        Long size,
        String eTag,
        Instant lastModified,
        String contentType,
        byte[] bytes) {

    public boolean tooLarge() {
        return bytes == null;
    }
}
