package com.streamvessel.be.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;

/**
 * The catch-all chain for a process with no {@code server} role: no login surface to redirect to,
 * so everything is denied outright rather than challenged. Actuator never reaches this chain:
 * {@link ManagementSecurityConfig} claims it first.
 */
@Configuration
@Profile("!server")
public class NoLoginSecurityConfig {

    @Bean
    @Order(Ordered.LOWEST_PRECEDENCE)
    SecurityFilterChain noLoginSecurityFilterChain(HttpSecurity httpSecurity) throws Exception {
        return httpSecurity
                .csrf(csrf -> csrf.disable())
                .authorizeHttpRequests(auth -> auth.anyRequest().denyAll())
                .build();
    }
}
