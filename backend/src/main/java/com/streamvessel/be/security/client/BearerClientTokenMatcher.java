package com.streamvessel.be.security.client;

import com.streamvessel.be.security.BearerTokens;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Optional;
import org.springframework.security.web.util.matcher.RequestMatcher;

/**
 * {@link #extractToken} is the one parser for "is this a well-formed client bearer header" —
 * {@link ClientTokenAuthenticationFilter} uses it too, so the chain-selection decision here and
 * the authentication decision there can never disagree about what counts as a token.
 */
public class BearerClientTokenMatcher implements RequestMatcher {

    @Override
    public boolean matches(HttpServletRequest request) {
        return extractToken(request).isPresent();
    }

    /** Empty unless the header is a well-formed {@code Bearer svcs_...} Authorization header. */
    static Optional<String> extractToken(HttpServletRequest request) {
        return BearerTokens.extract(request, ClientTokenService.TOKEN_PREFIX);
    }
}
