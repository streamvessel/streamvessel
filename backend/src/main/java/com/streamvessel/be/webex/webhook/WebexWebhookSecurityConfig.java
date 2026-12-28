package com.streamvessel.be.webex.webhook;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;

/**
 * Webex's webhook chain: {@code /webex/webhook} and nothing else, anonymous, CSRF-exempt and
 * stateless. Webex's servers carry no session and no CSRF token; the HMAC signature the controller
 * checks is the authentication. Without this chain the login chain would refuse every event for
 * want of a CSRF token.
 */
@Configuration
public class WebexWebhookSecurityConfig {

    @Bean
    // After Zoom's webhook chain (HIGHEST_PRECEDENCE + 5); it matches nothing another chain does.
    @Order(Ordered.HIGHEST_PRECEDENCE + 6)
    SecurityFilterChain webexWebhookSecurityFilterChain(HttpSecurity http) throws Exception {
        // PathPatternRequestMatcher, never the request URI: it matches without the /be context path.
        return http.securityMatcher(PathPatternRequestMatcher.withDefaults().matcher("/webex/webhook"))
                .csrf(csrf -> csrf.disable())
                .cors(cors -> cors.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .securityContext(
                        context -> context.securityContextRepository(new RequestAttributeSecurityContextRepository()))
                .requestCache(cache -> cache.disable())
                .authorizeHttpRequests(auth -> auth.anyRequest().permitAll())
                .build();
    }
}
