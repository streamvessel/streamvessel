package com.streamvessel.be.recording;

import java.util.UUID;
import lombok.Getter;

/**
 * A recordings connection's grant is gone: revoked, deauthorized, or refused at refresh. Only the
 * user can fix it, by signing in again, so each provider answers its own 409; the archive pauses the
 * rule until then.
 */
@Getter
public abstract class ReauthorizeRequiredException extends RuntimeException {

    private final UUID connectionId;

    protected ReauthorizeRequiredException(String message, UUID connectionId) {
        super(message);
        this.connectionId = connectionId;
    }
}
