package com.streamvessel.be.security.client;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Not a bean: Boot auto-registers every Filter bean into the main servlet chain, which would run
 * bearer authentication application-wide. {@link com.streamvessel.be.config.ClientTokenSecurityConfig}
 * constructs it inline instead.
 *
 * Saved as well as held, as McpTokenAuthenticationFilter does: an assistant run streams its answer,
 * and its end is an ASYNC dispatch that re-runs the chain on a cleared holder with this filter
 * skipped. Refused there, the stream is cut short.
 */
@RequiredArgsConstructor
public class ClientTokenAuthenticationFilter extends OncePerRequestFilter {

    private final ClientTokenService clientTokenService;
    private final SecurityContextRepository securityContextRepository;

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        BearerClientTokenMatcher.extractToken(request)
                .flatMap(clientTokenService::verify)
                .ifPresent(token -> {
                    SecurityContext context = SecurityContextHolder.createEmptyContext();
                    context.setAuthentication(new ClientTokenAuthentication(token.getUserId(), token.getId()));
                    SecurityContextHolder.setContext(context);
                    securityContextRepository.saveContext(context, request, response);
                });
        filterChain.doFilter(request, response);
    }
}
