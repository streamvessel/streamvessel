package com.streamvessel.be.integration;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import java.util.Map;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Test-only login endpoint. Mounts at POST /test/login (a path already
 * permitAll + CSRF-ignored in production SecurityConfig) and mints a real
 * OAuth2 session through the unmodified production filter chain — the same
 * principal shape the controllers see in prod (a DefaultOAuth2User carrying
 * the `email` attribute). Imported only by AbstractS3E2ETest, never shipped.
 */
@TestConfiguration
public class TestLoginConfiguration {

    @RestController
    static class TestLoginController {

        private final SecurityContextRepository securityContextRepository = new HttpSessionSecurityContextRepository();

        @PostMapping("/test/login")
        void login(@RequestParam String email, HttpServletRequest request, HttpServletResponse response) {
            List<GrantedAuthority> authorities = List.of(new SimpleGrantedAuthority("OAUTH2_USER"));
            DefaultOAuth2User principal =
                    new DefaultOAuth2User(authorities, Map.of("email", email, "email_verified", true), "email");
            OAuth2AuthenticationToken authentication = new OAuth2AuthenticationToken(principal, authorities, "google");

            SecurityContext context = SecurityContextHolder.createEmptyContext();
            context.setAuthentication(authentication);
            SecurityContextHolder.setContext(context);
            securityContextRepository.saveContext(context, request, response);
        }
    }
}
