package com.streamvessel.be.ee.provider.pickup;

import jakarta.servlet.http.HttpSession;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;

/**
 * The one-time {@code state} of a started console sign-in, kept in the browser's pre-login session:
 * only its hash and expiry, as one string, so a session store never holds a class that could change.
 * Starting again replaces it, and taking it removes it whether or not it matches.
 */
final class PickupState {

    static final String ATTRIBUTE = "streamvessel.consoleSignIn.state";

    private static final SecureRandom RANDOM = new SecureRandom();

    private PickupState() {}

    /** A new state for this session, valid until {@code expiresAt}; the value goes to the pickup page. */
    static String issue(HttpSession session, Instant expiresAt) {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String state = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        session.setAttribute(ATTRIBUTE, hash(state) + ":" + expiresAt.getEpochSecond());
        return state;
    }

    /**
     * Removes the session's state and checks {@code presented} against it.
     *
     * @throws PickupRefusedException {@code SIGN_IN_EXPIRED} when the session has no state, it has
     *                                expired, or {@code presented} is not it
     */
    static void take(HttpSession session, String presented, Instant now) {
        Object stored = session == null ? null : session.getAttribute(ATTRIBUTE);
        if (session != null) {
            session.removeAttribute(ATTRIBUTE);
        }
        if (!(stored instanceof String kept) || presented == null || presented.isEmpty()) {
            throw expired("no sign-in was started in this browser session, or it was used already");
        }
        int separator = kept.indexOf(':');
        String expectedHash = kept.substring(0, separator);
        long expiresAt = Long.parseLong(kept.substring(separator + 1));
        boolean matches = MessageDigest.isEqual(
                expectedHash.getBytes(StandardCharsets.US_ASCII),
                hash(presented).getBytes(StandardCharsets.US_ASCII));
        if (!matches) {
            throw expired("the state is not this browser session's");
        }
        if (now.getEpochSecond() >= expiresAt) {
            throw expired("the sign-in was started too long ago");
        }
    }

    private static PickupRefusedException expired(String why) {
        return new PickupRefusedException(
                PickupRefusedException.Refusal.SIGN_IN_EXPIRED, "Sign-in state refused: " + why);
    }

    private static String hash(String state) {
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256").digest(state.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
