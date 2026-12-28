package com.streamvessel.be.service.model;

import com.streamvessel.be.service.storage.StorageException;

/**
 * A paged delete-by-prefix that failed after it had already removed objects. Those objects cannot
 * be brought back, so the count has to survive the failure instead of dying with the local variable
 * that held it — a caller that reports only the storage error cannot say how much of the prefix is
 * already gone.
 *
 * <p>Only thrown once something was actually deleted; a failure before that — including one where
 * every key so far was refused — is the plain {@link StorageException}, which describes the
 * situation exactly, nothing having been destroyed.
 */
public class PartialDeleteException extends RuntimeException {

    private final int deleted;

    public PartialDeleteException(int deleted, StorageException cause) {
        super(cause);
        this.deleted = deleted;
    }

    /**
     * Objects removed by the batches that <em>returned</em> before the failure — a lower bound
     * rather than everything gone: the batch in flight when it threw is not counted, though the
     * backend may already have applied part of it. Understating is the safe direction, and the
     * caller's message sends the model to {@code list_objects} for the real remainder either way.
     */
    public int getDeleted() {
        return deleted;
    }

    public StorageException getStorageCause() {
        return (StorageException) getCause();
    }
}
