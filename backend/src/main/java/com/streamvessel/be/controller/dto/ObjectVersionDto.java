package com.streamvessel.be.controller.dto;

import com.streamvessel.be.service.storage.ObjectVersion;
import java.util.Date;

/**
 * One entry in a file's history, as {@code GET /api/s3/object/versions} answers it.
 *
 * @param versionId the literal {@code "null"} for a file written before versioning was on
 * @param latest whether this is what the file shows now; a latest delete marker means it is deleted
 * @param deleteMarker a deletion, which has no size, ETag or storage class, and no content to read
 */
public record ObjectVersionDto(
        String key,
        String versionId,
        boolean latest,
        boolean deleteMarker,
        Long size,
        Date lastModified,
        String etag,
        String storageClass) {

    public static ObjectVersionDto of(ObjectVersion entry) {
        return new ObjectVersionDto(
                entry.key(),
                entry.versionId(),
                entry.latest(),
                entry.deleteMarker(),
                entry.size(),
                entry.lastModified() == null ? null : Date.from(entry.lastModified()),
                entry.eTag(),
                entry.storageClass());
    }
}
