package com.streamvessel.be.webex;

import com.streamvessel.be.recording.ReauthorizeRequiredException;
import java.util.UUID;

/**
 * The connection's Webex grant is gone: revoked, deauthorized, or refused at refresh with
 * {@code invalid_grant}, or its refresh token expired after 90 days unused. Only the user can fix it, by signing in to Webex again, so it answers 409
 * {@code WebexReauthorize} rather than a server fault.
 */
public class WebexReauthorizeException extends ReauthorizeRequiredException {

    public WebexReauthorizeException(UUID connectionId) {
        super("The Webex grant for connection " + connectionId + " needs signing in again", connectionId);
    }
}
