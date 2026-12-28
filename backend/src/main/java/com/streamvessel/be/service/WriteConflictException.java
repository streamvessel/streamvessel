package com.streamvessel.be.service;

import com.streamvessel.be.service.storage.StorageException;
import java.util.Optional;

/**
 * A write the caller conditioned on a revision with {@code If-Match} was refused because the object
 * is no longer that revision, so nothing was written. Raised only for a write that carried the
 * condition, a save or a restore of an old version: a 412 from anything else, such as a copy pinned
 * to its source's ETag, stays the {@link StorageException} it is.
 *
 * Either the provider refused the write, or, on a provider not known to honour {@code If-Match},
 * the backend found another ETag before writing; that one carries no provider answer.
 */
public class WriteConflictException extends RuntimeException {

    private final StorageException storageFailure;

    public WriteConflictException(StorageException storageFailure) {
        super(storageFailure.getMessage(), storageFailure);
        this.storageFailure = storageFailure;
    }

    private WriteConflictException(String message) {
        super(message);
        this.storageFailure = null;
    }

    /** The backend's own comparison found {@code currentETag} where the caller named {@code expectedETag}. */
    public static WriteConflictException foundBeforeWrite(String expectedETag, String currentETag) {
        return new WriteConflictException(
                "If-Match %s, but the object is now %s (compared before writing)".formatted(expectedETag, currentETag));
    }

    /** The backend found another current version than the one the caller named. */
    public static WriteConflictException versionFoundBeforeWrite(String expectedVersionId, String currentVersionId) {
        return new WriteConflictException("Expected version %s, but the current version is now %s"
                .formatted(expectedVersionId, currentVersionId));
    }

    /** The provider's refusal, for its status and text; empty when the backend's comparison found the conflict. */
    public Optional<StorageException> getStorageFailure() {
        return Optional.ofNullable(storageFailure);
    }

    /** One line for a log. */
    public String summary() {
        return storageFailure == null ? getMessage() : storageFailure.summary();
    }
}
