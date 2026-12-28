package com.streamvessel.be.provider.federation;

/**
 * Keys for a federated connection's user could not be had; {@link #errorCode()} says why. Callers that
 * record or report the failure catch this one type, whichever Enterprise code threw it.
 */
public abstract class FederatedKeysException extends RuntimeException {

    protected FederatedKeysException(String message) {
        super(message);
    }

    protected FederatedKeysException(String message, Throwable cause) {
        super(message, cause);
    }

    /** The {@code errorCode} clients get, which names what fixes it. */
    public abstract String errorCode();
}
