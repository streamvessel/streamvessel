package com.streamvessel.be.mcp.transport;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Answers {@code GET} and {@code HEAD /mcp} with 405: this server offers no listening stream. See
 * docs/design-notes/mcp-server.md, No listening stream.
 *
 * Not a bean, for the same reason {@link McpTokenAuthenticationFilter} is not:
 * {@link McpSecurityConfig} constructs it inline.
 */
public class McpListeningStreamRefusalFilter extends OncePerRequestFilter {

    /** Public so the e2e guards check the header against this rather than restating it. */
    public static final String ALLOWED_METHODS = "POST, DELETE";

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        // HEAD too: the servlet layer can serve it through the transport's GET route.
        if (HttpMethod.GET.matches(request.getMethod()) || HttpMethod.HEAD.matches(request.getMethod())) {
            response.setHeader(HttpHeaders.ALLOW, ALLOWED_METHODS);
            // setStatus, not sendError, for the reason the entry point gives in McpSecurityConfig.
            response.setStatus(HttpStatus.METHOD_NOT_ALLOWED.value());
            return;
        }
        filterChain.doFilter(request, response);
    }
}
