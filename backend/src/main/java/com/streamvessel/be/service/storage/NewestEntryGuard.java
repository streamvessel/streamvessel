package com.streamvessel.be.service.storage;

import java.util.EnumSet;
import java.util.Set;

/**
 * What purging one entry of a key's history needs. An older entry needs HISTORY and PURGE alone.
 * Purging the newest entry is not just a purge: a latest real version rolls the file back, and an
 * id of {@code "null"} on a bucket that is not versioning deletes the file for good, so both also
 * need DELETE; a latest delete marker brings the file back, so it also needs WRITE and REPLACE.
 * Checked in {@link V2StorageGateway} for every caller, since an owner gets the raw gateway.
 */
public final class NewestEntryGuard {

    /** The id S3 gives an entry written while the bucket was not versioning. */
    public static final String NULL_VERSION_ID = "null";

    private NewestEntryGuard() {}

    /**
     * @param latest the key's newest entry, or null when it has none
     * @param versionId the entry to purge
     */
    public static Set<FileOperation> operationsToPurge(ObjectVersion latest, String versionId) {
        Set<FileOperation> needed = EnumSet.of(FileOperation.HISTORY, FileOperation.PURGE);
        boolean isLatest = latest != null && versionId.equals(latest.versionId());
        if (NULL_VERSION_ID.equals(versionId) || (isLatest && !latest.deleteMarker())) {
            needed.add(FileOperation.DELETE);
        }
        if (isLatest && latest.deleteMarker()) {
            needed.add(FileOperation.WRITE);
            needed.add(FileOperation.REPLACE);
        }
        return needed;
    }

    /** Refuses with the first operation {@code held} lacks. */
    public static void require(ObjectVersion latest, String versionId, Set<FileOperation> held) {
        for (FileOperation operation : operationsToPurge(latest, versionId)) {
            if (!held.contains(operation)) {
                throw new FileOperationDeniedException(ScopedStorageGateway.Scoping.OWN_CONNECTION, operation);
            }
        }
    }
}
