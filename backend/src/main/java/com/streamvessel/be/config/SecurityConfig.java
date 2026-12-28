package com.streamvessel.be.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * Security beans needed by every role. The login surface itself lives in
 * {@link OAuthSecurityConfig}, server-role-only.
 */
@Configuration
@EnableWebSecurity
public class SecurityConfig {

    /**
     * Hashes the 6-digit login code. Cost 10 (~50-100ms) — it sits on the login path. Needed by
     * every role, so it must not follow the OAuth beans behind {@code @Profile("server")}.
     */
    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }
}
