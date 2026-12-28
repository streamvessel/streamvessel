package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.ReauthorizeRequiredException;
import java.util.UUID;

/**
 * The connection's Zoom grant is gone: revoked, deauthorized, or refused at refresh with
 * {@code invalid_grant}. Only the user can fix it, by signing in to Zoom again, so it answers 409
 * {@code ZoomReauthorize} rather than a server fault.
 */
public class ZoomReauthorizeException extends ReauthorizeRequiredException {

    public ZoomReauthorizeException(UUID connectionId) {
        super("The Zoom grant for connection " + connectionId + " needs signing in again", connectionId);
    }
}
