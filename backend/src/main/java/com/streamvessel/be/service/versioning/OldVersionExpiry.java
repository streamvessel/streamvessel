package com.streamvessel.be.service.versioning;

/** What happens to a file's earlier versions after a versioning change. */
public enum OldVersionExpiry {
    /** Removed the given number of days after they were replaced. */
    EXPIRES,
    /** Kept until someone deletes them: the user chose no expiry. */
    KEPT_UNTIL_DELETED,
    /** Kept until deleted: the provider does not support lifecycle rules (501). */
    NOT_SUPPORTED,
    /** Versioning is on, but the provider refused the lifecycle rule. */
    FAILED,
    /** Versioning was suspended; the lifecycle configuration was not touched. */
    UNCHANGED
}
