package com.streamvessel.be.service.storage.azure;

import java.util.List;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.web.cors.CorsConfiguration;

/**
 * Anonymous, CSRF-exempt and stateless: whoever holds a relayed link may use it, and {@link
 * AzureRelayController} opens its sealed ticket before anything else.
 */
@Configuration
public class AzureRelaySecurityConfig {

    @Bean
    // After the console pickup chain (HIGHEST_PRECEDENCE + 9); it matches nothing another chain does.
    @Order(Ordered.HIGHEST_PRECEDENCE + 10)
    SecurityFilterChain azureRelaySecurityFilterChain(HttpSecurity http) throws Exception {
        return http.securityMatcher(PathPatternRequestMatcher.withDefaults().matcher(AzureRelayLinks.PATH + "**"))
                .csrf(csrf -> csrf.disable())
                .cors(cors -> cors.configurationSource(request -> anyOrigin()))
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .securityContext(
                        context -> context.securityContextRepository(new RequestAttributeSecurityContextRepository()))
                .requestCache(cache -> cache.disable())
                .authorizeHttpRequests(auth -> auth.anyRequest().permitAll())
                .build();
    }

    /**
     * The web app can be open on another origin than the one links are made for. The link is the only
     * credential and no cookie counts here, so an origin decides nothing.
     */
    private static CorsConfiguration anyOrigin() {
        CorsConfiguration cors = new CorsConfiguration();
        cors.addAllowedOrigin(CorsConfiguration.ALL);
        cors.addAllowedHeader(CorsConfiguration.ALL);
        cors.setAllowedMethods(List.of("GET", "PUT"));
        cors.setExposedHeaders(AzureRelayController.PASSED_ON_READ);
        return cors;
    }
}
