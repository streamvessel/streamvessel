package com.streamvessel.be.ingest;

import com.streamvessel.be.security.BearerTokens;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Not a bean: Boot auto-registers every Filter bean into the main servlet chain, which would run
 * agent authentication application-wide. {@link IngestSecurityConfig} constructs it inline.
 *
 * A revoked agent's token is not authenticated; the request is marked so the entry point answers
 * 403 {@code agent_revoked} instead of 401.
 */
@RequiredArgsConstructor
class LogAgentTokenFilter extends OncePerRequestFilter {

    static final String REVOKED = LogAgentTokenFilter.class.getName() + ".REVOKED";

    private final LogAgentTokenService tokenService;
    private final boolean enabled;
    private final RequestMatcher tokenRoute;

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        if (!enabled) {
            IngestErrors.write(response, HttpServletResponse.SC_NOT_FOUND, "not_found", "Log ingest is not enabled");
            return;
        }
        // The token route is permitAll and reads no agent: a stale bearer left on a refresh would
        // otherwise cost a lookup whose answer nothing uses.
        if (tokenRoute.matches(request)) {
            filterChain.doFilter(request, response);
            return;
        }
        extractToken(request).flatMap(tokenService::verify).ifPresent(agent -> {
            if (agent.isRevoked()) {
                request.setAttribute(REVOKED, true);
                return;
            }
            SecurityContext context = SecurityContextHolder.createEmptyContext();
            context.setAuthentication(new LogAgentAuthentication(agent));
            SecurityContextHolder.setContext(context);
        });
        filterChain.doFilter(request, response);
    }

    /** Empty unless the header is a well-formed {@code Bearer svla_...}. */
    static Optional<String> extractToken(HttpServletRequest request) {
        return BearerTokens.extract(request, LogAgentTokenService.TOKEN_PREFIX);
    }
}
