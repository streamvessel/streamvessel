package com.streamvessel.be.webhook;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.transport.McpTokenAuthenticationFilter;
import com.streamvessel.be.security.BearerTokens;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatchers;

/**
 * Lets an MCP bearer ({@code svmcp_}, {@code svmcpa_}) call {@code /api/webhooks/**} and nothing
 * else, so the n8n node and agents can use the token they already hold. Matched on the header, like
 * the client-token chain, so a session request to the same paths keeps its own chain. The
 * automations permission is checked per call, in {@code McpCallContext}. With MCP switched off
 * ({@code app.mcp.enabled}) the chain still claims these requests but reads no token, so every MCP
 * bearer is refused here too and switching MCP off cuts every MCP client.
 */
@Configuration
@ConditionalOnSwitch(FeatureSwitch.AUTOMATIONS)
public class WebhookBearerSecurityConfig {

    static final String PATH = "/api/webhooks/**";

    static RequestMatcher matcher() {
        RequestMatcher mcpBearer = request ->
                BearerTokens.extract(request, McpTokenService.TOKEN_PREFIX).isPresent()
                        || BearerTokens.extract(request, McpTokenService.OAUTH_ACCESS_PREFIX)
                                .isPresent();
        return RequestMatchers.allOf(
                mcpBearer, PathPatternRequestMatcher.withDefaults().matcher(PATH));
    }

    @Bean
    // On the @Bean method: Spring ignores @Order on the @Configuration class. Runs after the
    // webhook-receiver chains (up to HIGHEST_PRECEDENCE + 6); no other chain matches these
    // requests, since the client-token chain wants an svcs_ bearer.
    @Order(Ordered.HIGHEST_PRECEDENCE + 7)
    SecurityFilterChain webhookBearerSecurityFilterChain(
            HttpSecurity http, McpTokenService mcpTokenService, FeatureSwitches features) throws Exception {
        SecurityContextRepository contextRepository = new RequestAttributeSecurityContextRepository();
        if (features.mcp()) {
            // Inline, never a @Bean: Boot auto-registers Filter beans into the main servlet chain.
            http.addFilterBefore(
                    new McpTokenAuthenticationFilter(mcpTokenService, contextRepository),
                    UsernamePasswordAuthenticationFilter.class);
        }
        return http.securityMatcher(matcher())
                // Bearer auth sends no ambient credentials, so CSRF does not apply.
                .csrf(csrf -> csrf.disable())
                .cors(cors -> cors.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .securityContext(context -> context.securityContextRepository(contextRepository))
                .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
                .exceptionHandling(handling -> handling.authenticationEntryPoint((req, res, ex) -> {
                    // The matcher requires the header, so a 401 here means the token was refused, or MCP is off.
                    res.setHeader(HttpHeaders.WWW_AUTHENTICATE, "Bearer error=\"invalid_token\"");
                    res.setStatus(401);
                }))
                .build();
    }
}
