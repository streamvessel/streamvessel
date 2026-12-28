package com.streamvessel.be.security.otp;

import com.streamvessel.be.controller.SwitchedOffEndpointFilter;
import com.streamvessel.be.security.SignInMethods;
import jakarta.servlet.Filter;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Email login (a code or magic link, for the web app and for packaged clients) is on unless
 * {@value #ENABLED_PROPERTY} is false, as a provider's dedicated install requires.
 */
@Configuration
public class EmailLoginConfiguration {

    public static final String ENABLED_PROPERTY = "app.auth.email-login.enabled";

    /**
     * Off, every email-login path answers 404 and no code is mailed. Read through
     * {@link SignInMethods}, as the install config reads it.
     */
    @Bean
    FilterRegistrationBean<Filter> emailLoginSwitchedOff(SignInMethods signInMethods) {
        var registration =
                SwitchedOffEndpointFilter.registration("emailLoginSwitchedOff", "/auth/otp/*", "/auth/token/otp/*");
        registration.setEnabled(!signInMethods.email());
        return registration;
    }
}
