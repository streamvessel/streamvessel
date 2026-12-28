package com.streamvessel.be.service.versioning;

import com.streamvessel.be.service.storage.StorageException;

/** Turning versioning on, answered 501 by the storage: it has no versioning. */
public class VersioningNotSupportedException extends RuntimeException {

    public static final String ERROR_CODE = "VersioningNotSupported";

    private final StorageException refusal;

    public VersioningNotSupportedException(StorageException refusal) {
        super("This storage has no versioning, so it cannot be turned on.", refusal);
        this.refusal = refusal;
    }

    public StorageException refusal() {
        return refusal;
    }
}
