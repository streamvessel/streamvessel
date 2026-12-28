package com.streamvessel.be.security;

import java.util.UUID;

/**
 * A stored secret could not be decrypted: the ciphertext, the salt and {@code app.password} do not
 * agree. Typed rather than generic because the only remedy is the user re-entering the secret, so
 * callers turn it into an actionable answer rather than a 500.
 *
 * <p>{@link #getConnectionId()} is null when the exception is raised below the connection layer —
 * {@link EncryptorService} sees a ciphertext and a salt and cannot know which row they came from.
 * {@code ConnectionSecrets} is the seam that knows, and rethrows naming it.
 */
public class SecretDecryptionException extends RuntimeException {

    /** The {@code errorCode} clients and stored check errors use for this state. */
    public static final String ERROR_CODE = "SecretKeyUnreadable";

    private final UUID connectionId;

    SecretDecryptionException(String message) {
        this(message, null);
    }

    SecretDecryptionException(String message, Throwable cause) {
        super(message, cause);
        this.connectionId = null;
    }

    /** Names the row that will not open — the only form callers outside this package can raise. */
    public static SecretDecryptionException forConnection(UUID connectionId) {
        return new SecretDecryptionException(connectionId);
    }

    private SecretDecryptionException(UUID connectionId) {
        // No cause: it is logged at the seam, and carrying it here is what put the frames in the log.
        super("Stored secret key is unreadable");
        this.connectionId = connectionId;
    }

    /** The connection whose stored secret will not open, or null if raised below that layer. */
    public UUID getConnectionId() {
        return connectionId;
    }
}
