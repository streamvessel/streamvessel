package com.streamvessel.be.ee.provider.pickup;

import com.streamvessel.be.ee.service.FederatedKeys;
import com.streamvessel.be.security.SignedInUser;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Ends a Stream Vessel session signed in from the console once the console session has ended, even
 * while it is in use. Runs ahead of Spring Security, so the request goes on signed out. Only a
 * console sign-in sets the end, as epoch seconds.
 */
public class ConsoleSessionEndFilter extends OncePerRequestFilter {

    public static final String ATTRIBUTE = "streamvessel.consoleSignIn.endsAt";

    private final Clock clock;
    private final FederatedKeys federatedKeys;

    public ConsoleSessionEndFilter(Clock clock, FederatedKeys federatedKeys) {
        this.clock = clock;
        this.federatedKeys = federatedKeys;
    }

    /** Ends {@code session} at {@code endsAt}; the store also drops it once idle that long. */
    static void endAt(HttpSession session, Instant endsAt, Instant now) {
        session.setAttribute(ATTRIBUTE, endsAt.getEpochSecond());
        long secondsLeft = Math.max(1, endsAt.getEpochSecond() - now.getEpochSecond());
        int idleLimit = session.getMaxInactiveInterval();
        if (idleLimit <= 0 || secondsLeft < idleLimit) {
            session.setMaxInactiveInterval((int) secondsLeft);
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        HttpSession session = request.getSession(false);
        if (session != null
                && session.getAttribute(ATTRIBUTE) instanceof Long endsAt
                && clock.instant().getEpochSecond() >= endsAt) {
            // Forgotten here: Spring Session JDBC tells no listener that the session ended.
            SignedInUser.idOf(session).ifPresent(federatedKeys::forget);
            session.invalidate();
        }
        chain.doFilter(request, response);
    }
}
