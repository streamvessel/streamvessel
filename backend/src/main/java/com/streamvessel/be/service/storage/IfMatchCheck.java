package com.streamvessel.be.service.storage;

/**
 * How a write's {@code If-Match} was held, so the caller knows how far to trust it. Reported only
 * for a write that carried one.
 */
public enum IfMatchCheck {
    /** The provider refused any other revision in the write itself; nothing can slip in between. */
    CHECKED_BY_PROVIDER,
    /**
     * The provider is not known to honour {@code If-Match} on a PUT, so the backend compared the
     * object's current ETag just before writing. A change that lands between the compare and the end
     * of the write is overwritten: a moment for a small write, the whole upload for one sent in parts.
     */
    CHECKED_BEFORE_WRITE
}
