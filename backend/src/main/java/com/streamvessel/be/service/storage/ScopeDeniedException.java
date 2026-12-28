package com.streamvessel.be.service.storage;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * A request refused because it fell outside what the caller may reach. Raised only by
 * {@link ScopedStorageGateway}.
 *
 * Carries the {@link ScopedStorageGateway.Scoping} it came from, so a caller tells an owner's
 * own-scope refusal from a recipient's share refusal by type rather than by wording.
 *
 * The reason is the REST wire format: clients read {@code OUT_OF_SCOPE} off it.
 */
public class ScopeDeniedException extends ResponseStatusException {

    /** Reason a recipient gets outside what they were shared. */
    private static final String NOT_PERMITTED_BY_SHARE = "Not permitted by the shared access level";

    private final ScopedStorageGateway.Scoping scoping;

    public ScopeDeniedException(ScopedStorageGateway.Scoping scoping, String reason) {
        super(HttpStatus.FORBIDDEN, reason);
        this.scoping = scoping;
    }

    /** Outside what this caller was shared. */
    public static ScopeDeniedException share() {
        return new ScopeDeniedException(ScopedStorageGateway.Scoping.SHARE, NOT_PERMITTED_BY_SHARE);
    }

    /** Outside the part of the storage this connection reaches. */
    public static ScopeDeniedException outOfScope() {
        return new ScopeDeniedException(ScopedStorageGateway.Scoping.OWN_CONNECTION, ScopedStorageGateway.OUT_OF_SCOPE);
    }

    public ScopedStorageGateway.Scoping getScoping() {
        return scoping;
    }
}
