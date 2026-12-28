package com.streamvessel.be.repository.entity;

import com.streamvessel.be.service.storage.FileOperation;

/**
 * Access level a share grants over its scope, persisted as a string. The levels are not a line:
 * {@link #WRITE_ONLY} sits beside {@link #READ}, neither covering the other. Every comparison goes
 * through the operations a level allows ({@link FileOperation#allowedBy}), never the declaration
 * order.
 */
public enum SharePermission {

    /** List, download, read metadata. */
    READ,
    /** READ plus upload and metadata writes. */
    WRITE,
    /** WRITE plus delete and move. */
    FULL,
    /** Add new files only: no listing, no download, no replacing a file that is there. */
    WRITE_ONLY;

    /** True when this level allows everything {@code required} does. */
    public boolean covers(SharePermission required) {
        return FileOperation.allowedBy(this).containsAll(FileOperation.allowedBy(required));
    }

    /** True when {@code held} allows everything {@code wanted} does, where null is no access. */
    public static boolean holds(SharePermission held, SharePermission wanted) {
        return wanted == null || (held != null && held.covers(wanted));
    }

    /** The most both allow, or null when they share nothing: READ and WRITE_ONLY, the one pair neither covers. */
    public static SharePermission lower(SharePermission a, SharePermission b) {
        if (a == null || b == null) {
            return null;
        }
        return a.covers(b) ? b : b.covers(a) ? a : null;
    }

    /** The smallest level that allows what either does: READ and WRITE_ONLY together are WRITE. */
    public static SharePermission higher(SharePermission a, SharePermission b) {
        if (a == null || (b != null && b.covers(a))) {
            return b;
        }
        if (b == null || a.covers(b)) {
            return a;
        }
        return WRITE;
    }
}
