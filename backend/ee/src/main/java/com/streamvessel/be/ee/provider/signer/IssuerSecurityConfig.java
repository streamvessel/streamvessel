package com.streamvessel.be.ee.provider.signer;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;

/**
 * The issuer's chain: a GET of the discovery document or the JWKS, anonymous and stateless, since
 * the storage fetches both with no credentials. Nothing else matches it.
 */
@Configuration
@Profile("server")
@ConditionalOnBridgeMode
public class IssuerSecurityConfig {

    @Bean
    // After the automations bearer chain (HIGHEST_PRECEDENCE + 7); it matches nothing another chain does.
    @Order(Ordered.HIGHEST_PRECEDENCE + 8)
    SecurityFilterChain issuerSecurityFilterChain(HttpSecurity http) throws Exception {
        var paths = PathPatternRequestMatcher.withDefaults();
        return http.securityMatcher(new OrRequestMatcher(
                        paths.matcher(HttpMethod.GET, IssuerController.DISCOVERY),
                        paths.matcher(HttpMethod.GET, IssuerController.JWKS)))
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
