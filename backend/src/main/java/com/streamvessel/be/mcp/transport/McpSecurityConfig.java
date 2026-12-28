package com.streamvessel.be.mcp.transport;

import com.streamvessel.be.mcp.McpEndpoints;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.token.McpTokenService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.ai.mcp.server.webmvc.transport.WebMvcStreamableServerTransportProvider;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.access.intercept.AuthorizationFilter;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextRepository;

/**
 * Stateless bearer-only chain for the MCP endpoint, ahead of the session/OAuth2 chain. The matcher
 * must cover every route Spring AI registers; endpoints are pinned in application.properties rather
 * than inherited, and McpRouteCoverageE2ETest asserts the two agree.
 */
@Configuration
public class McpSecurityConfig {

    static final String[] MCP_PATHS = {McpEndpoints.MCP_PATH, McpEndpoints.MCP_PATH + "/**"};

    @Bean
    // On the @Bean METHOD, not the class: Spring never reads a bean's order from the declaring
    // @Configuration class, so annotating the class leaves this chain unordered and the catch-all
    // chain may claim /mcp first.
    @Order(Ordered.HIGHEST_PRECEDENCE + 1)
    SecurityFilterChain mcpSecurityFilterChain(
            HttpSecurity http,
            McpTokenService mcpTokenService,
            McpProperties mcpProperties,
            McpEndpoints endpoints,
            // Looked up when a session is evicted, not here: the transport is built alongside this chain.
            ObjectProvider<WebMvcStreamableServerTransportProvider> mcpTransport)
            throws Exception {
        // Request-scoped, never session-backed: it exists so the authentication survives the
        // servlet ASYNC dispatch that ends every tool call, not to remember a caller between
        // requests. Pinned explicitly so relaxing STATELESS later can't silently swap in the
        // session-backed default.
        SecurityContextRepository contextRepository = new RequestAttributeSecurityContextRepository();
        return http.securityMatcher(MCP_PATHS)
                // Bearer auth carries no ambient credentials, so CSRF has nothing to protect.
                .csrf(csrf -> csrf.disable())
                .cors(cors -> cors.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .securityContext(context -> context.securityContextRepository(contextRepository))
                .addFilterBefore(
                        new McpTokenAuthenticationFilter(mcpTokenService, contextRepository),
                        UsernamePasswordAuthenticationFilter.class)
                // Inline, never a @Bean: Boot auto-registers Filter beans into the main servlet
                // chain, application-wide.
                .addFilterBefore(new McpResponseStreamTimeoutFilter(), McpTokenAuthenticationFilter.class)
                // Inline for the same reason, and *after* the bearer filter: the cap budgets by
                // token, so it must not see a request before that token has been resolved.
                .addFilterAfter(
                        new McpSessionCapFilter(
                                mcpProperties.session().maxPerToken(),
                                mcpProperties.session().idleTtl(),
                                new TransportSessionCloser(mcpTransport)),
                        McpTokenAuthenticationFilter.class)
                // After authorization, so an anonymous GET still gets the 401 challenge.
                .addFilterAfter(new McpListeningStreamRefusalFilter(), AuthorizationFilter.class)
                .addFilterAfter(new McpRootsNoticeFilter(), McpListeningStreamRefusalFilter.class)
                .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
                .exceptionHandling(handling -> handling.authenticationEntryPoint((req, res, ex) -> {
                    // setStatus, not sendError: sendError triggers a servlet ERROR dispatch to
                    // /error, which this stateless chain has no reason to involve.
                    res.setHeader(HttpHeaders.WWW_AUTHENTICATE, bearerChallenge(endpoints, req));
                    res.setStatus(401);
                }))
                .build();
    }

    /**
     * The 401 challenge. An OAuth client starts sign-in only on a 401 and finds the authorization
     * server through {@code resource_metadata}. {@code error="invalid_token"} is added only when the
     * bearer filter was handed a token and refused it, which is what makes a client refresh rather
     * than start over. A personal-token client ignores both.
     */
    static String bearerChallenge(McpEndpoints endpoints, HttpServletRequest request) {
        String challenge = "Bearer resource_metadata=\"" + endpoints.protectedResourceMetadata(request) + "\"";
        return request.getAttribute(McpTokenAuthenticationFilter.REJECTED_TOKEN) == null
                ? challenge
                : challenge + ", error=\"invalid_token\"";
    }
}
