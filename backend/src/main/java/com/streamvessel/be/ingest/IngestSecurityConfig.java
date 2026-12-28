package com.streamvessel.be.ingest;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatchers;

/**
 * The log agents' chain: {@code /ingest/**} and nothing else. Without it the token route would fall
 * to the catch-all chain and be 403'd for want of a CSRF token, and a bad bearer would get a login
 * redirect. IngestScopeGuardTest pins the matcher; IngestE2ETest proves it under the /be context path.
 */
@Configuration
@EnableConfigurationProperties(IngestProperties.class)
public class IngestSecurityConfig {

    static final String TOKEN_PATH = "/ingest/oauth/token";

    @Bean
    // On the @Bean METHOD, not the class: Spring never reads a bean's order from the declaring
    // @Configuration class.
    @Order(Ordered.HIGHEST_PRECEDENCE + 4)
    SecurityFilterChain ingestSecurityFilterChain(
            HttpSecurity http, LogAgentTokenService tokenService, IngestProperties properties) throws Exception {
        // PathPatternRequestMatcher, never the request URI: the /be context path is absent in the
        // unit-test properties, so a URI matcher would pass every unit test and miss in production.
        RequestMatcher ingest = RequestMatchers.anyOf(
                PathPatternRequestMatcher.withDefaults().matcher("/ingest"),
                PathPatternRequestMatcher.withDefaults().matcher("/ingest/**"));
        RequestMatcher token = PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.POST, TOKEN_PATH);

        return http.securityMatcher(ingest)
                // Bearer and client-credential auth carry no ambient credentials, so CSRF has nothing
                // to protect — and the token route must not need a CSRF token.
                .csrf(csrf -> csrf.disable())
                // Agents are servers, never browsers: nothing here is meant to be called cross-origin.
                .cors(cors -> cors.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .securityContext(
                        context -> context.securityContextRepository(new RequestAttributeSecurityContextRepository()))
                .requestCache(cache -> cache.disable())
                .addFilterBefore(
                        new LogAgentTokenFilter(tokenService, properties.enabled(), token),
                        UsernamePasswordAuthenticationFilter.class)
                .authorizeHttpRequests(auth -> {
                    auth.requestMatchers(token).permitAll();
                    auth.anyRequest().hasRole("LOG_AGENT");
                })
                .exceptionHandling(handling -> handling.authenticationEntryPoint((req, res, ex) -> {
                    if (req.getAttribute(LogAgentTokenFilter.REVOKED) != null) {
                        IngestErrors.write(res, IngestException.agentRevoked());
                        return;
                    }
                    res.setHeader(
                            HttpHeaders.WWW_AUTHENTICATE,
                            LogAgentTokenFilter.extractToken(req).isPresent()
                                    ? "Bearer error=\"invalid_token\""
                                    : "Bearer");
                    IngestErrors.write(res, IngestException.invalidToken());
                }))
                .build();
    }
}
