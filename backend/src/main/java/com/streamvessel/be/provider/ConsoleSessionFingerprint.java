package com.streamvessel.be.provider;

import jakarta.servlet.http.HttpSession;
import java.util.Optional;

/**
 * Which session of a provider's console a Stream Vessel session was signed in from. Signing in from a
 * console is an Enterprise feature, so {@code ee/} holds the one implementation.
 */
public interface ConsoleSessionFingerprint {

    /** @param session may be null; the answer is then empty, as for a session signed in any other way */
    Optional<String> of(HttpSession session);
}
