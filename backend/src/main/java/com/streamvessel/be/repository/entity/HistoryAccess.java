package com.streamvessel.be.repository.entity;

import com.streamvessel.be.service.storage.FileOperation;
import java.util.EnumSet;
import java.util.Set;

/**
 * What a share lets its recipient do with a file's history, beside its level. Persisted as a
 * string; the order is a line, each value allowing everything the one before it does. What the
 * recipient can then do also needs the level's own rights: restoring needs Read and write, purging
 * a Full share. See docs/design-notes/versioning.md.
 */
public enum HistoryAccess {
    /** No old versions and no deleted files. Every share starts here. */
    NONE,
    /** See old versions and deleted files; restore and undelete where the level may edit. */
    SEE,
    /** Also permanently delete versions. Only a Full share holds it. */
    PURGE;

    /** The history operations this value adds to a level's. */
    public Set<FileOperation> operations() {
        return switch (this) {
            case NONE -> EnumSet.noneOf(FileOperation.class);
            case SEE -> EnumSet.of(FileOperation.HISTORY);
            case PURGE -> EnumSet.of(FileOperation.HISTORY, FileOperation.PURGE);
        };
    }

    /**
     * The most of this value {@code level} can hold: history needs a level that lists and opens,
     * purge a Full one. Lowering Full to Read and write turns purge into see.
     */
    public HistoryAccess within(SharePermission level) {
        return lower(this, most(level));
    }

    /** The most history a level can hold. */
    public static HistoryAccess most(SharePermission level) {
        if (level == null || !FileOperation.allowedBy(level).contains(FileOperation.OPEN)) {
            return NONE;
        }
        return level == SharePermission.FULL ? PURGE : SEE;
    }

    public static HistoryAccess lower(HistoryAccess a, HistoryAccess b) {
        return a.compareTo(b) <= 0 ? a : b;
    }

    public static HistoryAccess higher(HistoryAccess a, HistoryAccess b) {
        return a.compareTo(b) >= 0 ? a : b;
    }
}
