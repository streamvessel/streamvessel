package com.streamvessel.be.ee.provider.pickup;

import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.ee.service.FederatedKeys;
import java.time.Clock;
import org.springframework.boot.security.autoconfigure.web.servlet.SecurityFilterProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;

/**
 * The console sign-in's own chain, matching its two paths and nothing else. It has no CSRF token
 * and no CORS: the pickup page form-POSTs from the console's origin, where it cannot read this
 * install's CSRF cookie. The one-time state and the Origin check stand in for the token
 * ({@link ConsoleSessionPickupController}). Every other path keeps the catch-all chain's CSRF.
 */
@Configuration
@Profile("server")
@ConditionalOnBridgeMode
public class ConsoleSessionPickupSecurityConfig {

    @Bean
    // After the issuer's chain (HIGHEST_PRECEDENCE + 8); it matches nothing another chain does.
    @Order(Ordered.HIGHEST_PRECEDENCE + 9)
    SecurityFilterChain consoleSessionPickupSecurityFilterChain(HttpSecurity http) throws Exception {
        var paths = PathPatternRequestMatcher.withDefaults();
        return http.securityMatcher(new OrRequestMatcher(
                        paths.matcher(HttpMethod.GET, ConsoleSessionPickupController.START),
                        // Every method, so a GET is answered 405 here rather than by the catch-all.
                        paths.matcher(ConsoleSessionPickupController.PICKUP)))
                .csrf(csrf -> csrf.disable())
                .cors(cors -> cors.disable())
                .requestCache(cache -> cache.disable())
                .authorizeHttpRequests(auth -> auth.anyRequest().permitAll())
                .build();
    }

    /** Ahead of Spring Security, so a session past its console session's end is signed out first. */
    @Bean
    FilterRegistrationBean<ConsoleSessionEndFilter> consoleSessionEnd(Clock clock, FederatedKeys federatedKeys) {
        var registration = new FilterRegistrationBean<>(new ConsoleSessionEndFilter(clock, federatedKeys));
        registration.setOrder(SecurityFilterProperties.DEFAULT_FILTER_ORDER - 1);
        return registration;
    }
}
