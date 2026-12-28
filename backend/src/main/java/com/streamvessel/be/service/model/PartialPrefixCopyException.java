package com.streamvessel.be.service.model;

/**
 * A paged copy or move that failed after objects had already landed at the destination. The counts
 * have to survive the failure instead of dying with the local variables that held them: on a move
 * some sources are already gone, and a caller told only the storage error cannot say how far the
 * folder was split across two places.
 *
 * Deliberately not {@link PartialDeleteException}. That one counts removals, and reusing it here
 * would make {@code getDeleted()} mean "copied" at the copy call sites — the same shared-field-whose-
 * name-lies problem {@code McpBatchDeleteResult} exists to avoid.
 *
 * Only thrown once something was copied; a failure before that is the plain cause, which describes
 * the situation exactly with nothing yet written.
 */
public class PartialPrefixCopyException extends RuntimeException {

    private final int copied;
    private final int sourcesDeleted;

    public PartialPrefixCopyException(int copied, int sourcesDeleted, RuntimeException cause) {
        super(cause);
        this.copied = copied;
        this.sourcesDeleted = sourcesDeleted;
    }

    /** Objects whose copy landed at the destination before the failure. */
    public int getCopied() {
        return copied;
    }

    /**
     * Sources removed so far, which on a copy is always zero. A page's sources are deleted only
     * after every copy in that page has landed, so a failure part-way through a page has removed
     * nothing from it — the count covers whole pages that completed earlier.
     */
    public int getSourcesDeleted() {
        return sourcesDeleted;
    }

    /** The storage or scope failure that ended the run. */
    public RuntimeException getRunCause() {
        return (RuntimeException) getCause();
    }
}
