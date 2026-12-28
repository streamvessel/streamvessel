package com.streamvessel.be.config;

import org.springframework.boot.health.actuate.endpoint.HealthEndpoint;
import org.springframework.boot.micrometer.metrics.actuate.endpoint.MetricsEndpoint;
import org.springframework.boot.security.autoconfigure.actuate.web.servlet.EndpointRequest;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;

/**
 * Actuator's own chain, for every role. Health and metrics are anonymous: the management port is
 * internal-only, and that is the boundary, so this chain adds no credentials of its own. Any other
 * exposed endpoint is denied, so adding one to {@code exposure.include} cannot open it by accident.
 */
@Configuration
public class ManagementSecurityConfig {

    @Bean
    // Ahead of the catch-all chain, which would otherwise decide actuator. The chains before this
    // one match only their own paths (the MCP authorization server, /mcp, /api and /auth), never
    // actuator's.
    @Order(Ordered.HIGHEST_PRECEDENCE + 3)
    SecurityFilterChain managementSecurityFilterChain(HttpSecurity http) throws Exception {
        return http.securityMatcher(EndpointRequest.toAnyEndpoint())
                .csrf(csrf -> csrf.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> {
                    auth.requestMatchers(EndpointRequest.to(HealthEndpoint.class, MetricsEndpoint.class))
                            .permitAll();
                    auth.anyRequest().denyAll();
                })
                .build();
    }
}
