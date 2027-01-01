package com.streamvessel.be.config;

import com.streamvessel.be.security.client.BearerClientTokenMatcher;
import com.streamvessel.be.security.client.ClientTokenAuthenticationFilter;
import com.streamvessel.be.security.client.ClientTokenService;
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
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatchers;

/**
 * Stateless bearer chain for packaged clients. A client token authorizes /api/** plus GET /auth and
 * DELETE /auth/token — the whole account API, because the extension is a second full interface to
 * the account rather than a read-only companion. A stolen token is therefore worth what a stolen
 * session is: it reads plaintext access keys and can grant other accounts access to the storage.
 *
 * The routes that mint a token must stay outside this matcher, which selects on the header being
 * present: under anyRequest().authenticated() a client holding a dead token would have its
 * replacement request 401'd before the controller ran, and could never sign in again.
 * ClientTokenScopeGuardTest fails if the matched set reaches any other mapped route.
 */
@Configuration
public class ClientTokenSecurityConfig {

    @Bean
    // On the @Bean METHOD, not the class: Spring never reads a bean's order from the declaring
    // @Configuration class.
    @Order(Ordered.HIGHEST_PRECEDENCE + 2)
    SecurityFilterChain clientTokenSecurityFilterChain(HttpSecurity http, ClientTokenService clientTokenService)
            throws Exception {
        RequestMatcher getAuth = PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.GET, "/auth");
        RequestMatcher deleteToken = PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.DELETE, "/auth/token");
        RequestMatcher api = PathPatternRequestMatcher.withDefaults().matcher("/api/**");
        // allOf(header, anyOf(...)) — allOf(header, getAuth, deleteToken) matches nothing, since no
        // request is both a GET and a DELETE.
        RequestMatcher matcher =
                RequestMatchers.allOf(new BearerClientTokenMatcher(), RequestMatchers.anyOf(getAuth, deleteToken, api));

        SecurityContextRepository contexts = new RequestAttributeSecurityContextRepository();

        return http.securityMatcher(matcher)
                // Bearer auth carries no ambient credentials, so CSRF has nothing to protect —
                // an attacker who can set Authorization already holds the token.
                .csrf(csrf -> csrf.disable())
                // Removes only Security's CorsFilter. The extension reaches these routes under a
                // granted host permission, so the browser never preflights them; a preflight would
                // fail anyway, because AppConfiguration's allowedHeaders omits Authorization.
                .cors(cors -> cors.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                // Already the STATELESS default; pinned explicitly so relaxing STATELESS later
                // cannot silently swap in the session-backed repository.
                .securityContext(context -> context.securityContextRepository(contexts))
                .addFilterBefore(
                        new ClientTokenAuthenticationFilter(clientTokenService, contexts),
                        UsernamePasswordAuthenticationFilter.class)
                .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
                .exceptionHandling(handling -> handling.authenticationEntryPoint((req, res, ex) -> {
                    // setStatus, not sendError: sendError triggers a servlet ERROR dispatch to
                    // /error, which this stateless chain has no reason to involve.
                    // invalid_token, never a bare challenge: the securityMatcher requires the
                    // header, so a 401 here always means the token was bad, never missing.
                    res.setHeader(HttpHeaders.WWW_AUTHENTICATE, "Bearer error=\"invalid_token\"");
                    res.setStatus(401);
                }))
                .build();
    }
}
