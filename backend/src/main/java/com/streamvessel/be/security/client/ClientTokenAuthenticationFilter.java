package com.streamvessel.be.security.client;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Not a bean: Boot auto-registers every Filter bean into the main servlet chain, which would run
 * bearer authentication application-wide. {@link com.streamvessel.be.config.ClientTokenSecurityConfig}
 * constructs it inline instead.
 *
 * Holder only, not saved: this guards the synchronous GET /auth and DELETE /auth/token, which
 * never trigger the async dispatch that clears the holder. If either becomes async, this needs
 * a SecurityContextRepository as McpTokenAuthenticationFilter has.
 */
@RequiredArgsConstructor
public class ClientTokenAuthenticationFilter extends OncePerRequestFilter {

    private final ClientTokenService clientTokenService;

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        BearerClientTokenMatcher.extractToken(request)
                .flatMap(clientTokenService::verify)
                .ifPresent(token -> {
                    SecurityContext context = SecurityContextHolder.createEmptyContext();
                    context.setAuthentication(new ClientTokenAuthentication(token.getUserId(), token.getId()));
                    SecurityContextHolder.setContext(context);
                });
        filterChain.doFilter(request, response);
    }
}
