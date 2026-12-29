package com.streamvessel.be.controller.dto;

import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.versioning.OldVersionExpiry;

/**
 * One bucket's versioning: {@code ON}, {@code SUSPENDED}, {@code NEVER_ON},
 * {@code NOT_SUPPORTED}, or {@code NOT_REPORTED} for Azure, which does not tell.
 * The other fields are the owner's: a share recipient gets the status alone, with {@code canChange}
 * false and the rest null.
 *
 * @param canChange whether this caller may turn versioning on or suspend it here, decided by the
 *     server from the scoping, the provider, Object Lock and MFA delete
 * @param managedByProvider the provider decides this bucket's versioning: Backblaze B2, whose
 *     buckets always keep versions, or a provider's own connection on a dedicated install
 * @param mfaDelete whether deleting a version needs MFA, which this app cannot send; null when the
 *     storage would not say
 * @param objectLock whether Object Lock is on, which keeps versioning from being suspended; null when
 *     the storage would not say
 * @param oldVersionExpiry whether the bucket's lifecycle removes old versions: {@code EXPIRES},
 *     {@code KEPT_UNTIL_DELETED}, {@code NOT_SUPPORTED} (501) or {@code FAILED} (refused)
 * @param expireOldVersionsAfterDays the fewest days after which a rule removes a replaced version
 */
public record BucketVersioningDto(
        BucketVersioning status,
        boolean canChange,
        Boolean managedByProvider,
        Boolean mfaDelete,
        Boolean objectLock,
        OldVersionExpiry oldVersionExpiry,
        Integer expireOldVersionsAfterDays) {

    public BucketVersioningDto(BucketVersioning status) {
        this(status, false, null, null, null, null, null);
    }
}
