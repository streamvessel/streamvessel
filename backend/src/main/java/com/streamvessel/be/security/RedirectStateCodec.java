package com.streamvessel.be.security;

import com.streamvessel.be.util.Base64Url;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

/**
 * Encodes/decodes the optional post-login redirect that rides along in the OAuth2 {@code state}.
 *
 * <p>The {@link #MARKER} makes our state self-identifying, which is the whole point: Spring's own
 * default state is a random Base64URL CSRF token, so it is simply "not ours" and the ordinary
 * no-redirect login never has to fail a JSON parse to discover that. A state that *is* marked but
 * won't decode is a genuine anomaly (corrupted or tampered with) and is worth a warning.
 *
 * <p>Base64URL's alphabet ({@code A-Za-z0-9-_}) never contains {@code '.'}, so the marker cannot
 * collide with a default state. The dedicated mapper keeps this wire format stable and symmetric,
 * independent of however the application-wide {@code ObjectMapper} is configured.
 */
@Slf4j
public final class RedirectStateCodec {

    static final String MARKER = "sv1.";

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private RedirectStateCodec() {}

    public static String encode(StateWithRedirectURI state) {
        return MARKER + Base64Url.encode(MAPPER.writeValueAsBytes(state));
    }

    /** Empty when the state is not ours (the ordinary login) or is marked but undecodable. */
    public static Optional<StateWithRedirectURI> decode(String state) {
        if (state == null || !state.startsWith(MARKER)) {
            return Optional.empty();
        }
        try {
            byte[] payload = Base64Url.decode(state.substring(MARKER.length()));
            return Optional.of(MAPPER.readValue(payload, StateWithRedirectURI.class));
        } catch (JacksonException | IllegalArgumentException e) {
            log.warn("Discarding malformed OAuth2 redirect state", e);
            return Optional.empty();
        }
    }
}
