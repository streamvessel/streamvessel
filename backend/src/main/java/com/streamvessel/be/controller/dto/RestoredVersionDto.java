package com.streamvessel.be.controller.dto;

import java.util.Date;

/**
 * The version a restore made current.
 *
 * @param versionId the new current version, a copy of {@code restoredFromVersionId}; null where the
 *     provider named none
 * @param replacedVersionId the version that was current before, which a restore of it undoes; null
 *     when the file was deleted or had never been versioned. The literal {@code "null"} means it
 *     was written while versioning was off or suspended, and the restore replaced it and kept no copy.
 */
public record RestoredVersionDto(
        String key,
        String versionId,
        String etag,
        Long size,
        Date lastModified,
        String restoredFromVersionId,
        String replacedVersionId) {}
