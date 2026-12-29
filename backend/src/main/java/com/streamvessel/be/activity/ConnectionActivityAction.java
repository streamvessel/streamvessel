package com.streamvessel.be.activity;

/** What a row of a connection's activity records. */
public enum ConnectionActivityAction {
    /** A version was copied on top of the current file. */
    RESTORE,
    /** A deleted file's delete markers were removed. */
    UNDELETE,
    /** A version or delete marker was deleted for good. */
    PURGE,
    VERSIONING_TURNED_ON,
    VERSIONING_SUSPENDED,
    /** The History setting of a share on the connection changed. */
    SHARE_HISTORY_CHANGED
}
