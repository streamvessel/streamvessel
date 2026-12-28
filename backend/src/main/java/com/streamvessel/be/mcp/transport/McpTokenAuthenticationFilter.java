package com.streamvessel.be.mcp.transport;

import com.streamvessel.be.mcp.token.McpTokenService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Not a bean: Boot auto-registers every Filter bean into the main servlet chain, which would run
 * bearer authentication application-wide. {@link McpSecurityConfig} constructs it inline instead.
 */
@RequiredArgsConstructor
public class McpTokenAuthenticationFilter extends OncePerRequestFilter {

    private static final String BEARER = "Bearer ";

    /** Set when a bearer token was presented and refused, so the 401 can say {@code invalid_token}. */
    static final String REJECTED_TOKEN = McpTokenAuthenticationFilter.class.getName() + ".rejected";

    private final McpTokenService mcpTokenService;
    private final SecurityContextRepository securityContextRepository;

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        // RFC 7235 §2.1: the scheme word is case-insensitive, the token is not. The guard also
        // keeps null out of verify(), which hashes its argument.
        if (header != null && header.regionMatches(true, 0, BEARER, 0, BEARER.length())) {
            mcpTokenService
                    .verify(header.substring(BEARER.length()))
                    .ifPresentOrElse(
                            token -> {
                                SecurityContext context = SecurityContextHolder.createEmptyContext();
                                context.setAuthentication(new McpTokenAuthentication(
                                        token.getUserId(),
                                        token.getFilePermissions(),
                                        token.getId(),
                                        mcpTokenService.scopesOf(token),
                                        mcpTokenService.auditLogEnabled(token),
                                        token.getKind(),
                                        token.getAutomations(),
                                        token.getName()));
                                SecurityContextHolder.setContext(context);
                                // Saved, not just held: a tools/call ends in an ASYNC dispatch that re-runs
                                // the chain on a cleared holder with this filter skipped
                                // (OncePerRequestFilter.shouldNotFilterAsyncDispatch).
                                securityContextRepository.saveContext(context, request, response);
                            },
                            () -> request.setAttribute(REJECTED_TOKEN, Boolean.TRUE));
        }
        filterChain.doFilter(request, response);
    }
}
