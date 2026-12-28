package com.streamvessel.be.mcp.transport;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Duration;
import org.springframework.http.HttpMethod;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Bounds how long a {@code POST /mcp} response stream may hold its async context open. mcp-core
 * 2.0.0 leaks one per unhandled JSON-RPC method, and the transport sets its own async timeout to 0
 * (= never), which is what {@code spring.mvc.async.request-timeout} cannot override. {@code GET
 * /mcp} never reaches the transport ({@link McpListeningStreamRefusalFilter}); were it let through
 * again, it would be a listening stream and must stay uncapped. {@code DELETE} never goes async.
 *
 * Five seconds is slack for an in-flight completion to land, not a budget for real work: under
 * {@code spring.ai.mcp.server.type=SYNC} a tool runs and closes its stream on the initial dispatch,
 * before this filter regains control. Raise it before switching the server to {@code ASYNC}.
 *
 * Not a bean, for the same reason {@link McpTokenAuthenticationFilter} is not: Boot
 * auto-registers every {@code Filter} bean into the main servlet chain, application-wide.
 * {@link McpSecurityConfig} constructs it inline.
 */
public class McpResponseStreamTimeoutFilter extends OncePerRequestFilter {

    /** Public so the e2e guard derives its deadlines from the cap instead of restating it. */
    public static final Duration TIMEOUT = Duration.ofSeconds(5);

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        try {
            filterChain.doFilter(request, response);
        } finally {
            // After the chain: the transport starts async inside the handler, and the timeout it
            // sets there (0 = never) is what has to be overridden. In a finally, because a chain
            // that throws after async started leaves exactly the stream this filter exists for.
            if (HttpMethod.POST.matches(request.getMethod()) && request.isAsyncStarted()) {
                try {
                    request.getAsyncContext().setTimeout(TIMEOUT.toMillis());
                } catch (IllegalStateException alreadyFinished) {
                    // The stream completed between the check and here; nothing left to reclaim.
                }
            }
        }
    }
}
