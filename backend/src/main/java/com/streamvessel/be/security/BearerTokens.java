package com.streamvessel.be.security;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Optional;
import org.springframework.http.HttpHeaders;

/** The one parser for "is this a well-formed {@code Bearer <prefix>...} Authorization header". */
public final class BearerTokens {

    private static final String BEARER = "Bearer ";

    private BearerTokens() {}

    /** The token after {@code Bearer }, or empty unless it starts with {@code prefix}. */
    public static Optional<String> extract(HttpServletRequest request, String prefix) {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        // regionMatches, not startsWith: RFC 7235 makes the scheme case-insensitive while the
        // token is case-sensitive, so the two halves are compared differently.
        if (header != null
                && header.regionMatches(true, 0, BEARER, 0, BEARER.length())
                && header.startsWith(prefix, BEARER.length())) {
            return Optional.of(header.substring(BEARER.length()));
        }
        return Optional.empty();
    }
}
