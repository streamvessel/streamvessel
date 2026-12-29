package com.streamvessel.be.service.model;

import com.streamvessel.be.service.storage.DeleteFailure;
import java.util.List;

/**
 * Outcome of a paged delete-by-prefix.
 *
 * @param deleted   keys the backend took: handed over, minus the ones its response refused.
 * @param failures  keys the backend refused; empty on a clean run. They still exist.
 * @param truncated the ceiling was hit before the prefix was exhausted — objects remain.
 * @param foldersLeft an emptied folder could not be removed; only storage that keeps folders has any.
 */
public record DeleteResult(int deleted, List<DeleteFailure> failures, boolean truncated, boolean foldersLeft) {

    public DeleteResult(int deleted, List<DeleteFailure> failures, boolean truncated) {
        this(deleted, failures, truncated, false);
    }
}
