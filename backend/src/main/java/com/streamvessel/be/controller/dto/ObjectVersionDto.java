package com.streamvessel.be.controller.dto;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;

/**
 * One entry in a file's history, as {@code GET /api/s3/object/versions} answers it.
 *
 * @param versionId the literal {@code "null"} for a file written before versioning was on
 * @param latest whether this is what the file shows now; a latest delete marker means it is deleted
 * @param deleteMarker a deletion, which has no size, ETag or storage class, and no content to read
 * @param permission the caller's level at the key, as a listed file carries it: null where they
 *     may see it but do nothing
 * @param history what the caller may do with the key's history
 */
public record ObjectVersionDto(
        String key,
        String versionId,
        boolean latest,
        boolean deleteMarker,
        Long size,
        Date lastModified,
        String etag,
        String storageClass,
        SharePermission permission,
        HistoryAccess history) {

    /** The entry, with what the caller may do at its key, so a recipient's actions follow each file. */
    public static ObjectVersionDto of(ObjectVersion entry, StorageGateway gw, String bucket) {
        return new ObjectVersionDto(
                entry.key(),
                entry.versionId(),
                entry.latest(),
                entry.deleteMarker(),
                entry.size(),
                entry.lastModified() == null ? null : Date.from(entry.lastModified()),
                entry.eTag(),
                entry.storageClass(),
                gw.permissionAt(bucket, entry.key()),
                gw.historyAt(bucket, entry.key()));
    }
}
