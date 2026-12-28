package com.streamvessel.be.security;

import com.streamvessel.be.security.otp.EmailLoginConfiguration;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;

@Configuration
public class SignInMethodConfiguration {

    /**
     * Read once at start-up. Email is a converted boolean (off, no and 0 all switch it off); Boot
     * registers no repository when neither Google nor GitHub is configured.
     */
    @Bean
    SignInMethods signInMethods(
            ObjectProvider<InMemoryClientRegistrationRepository> clientRegistrations,
            @Value("${" + EmailLoginConfiguration.ENABLED_PROPERTY + ":true}") boolean email) {
        InMemoryClientRegistrationRepository registrations = clientRegistrations.getIfAvailable();
        return new SignInMethods(
                registrations != null && registrations.findByRegistrationId("google") != null,
                registrations != null
                        && registrations.findByRegistrationId(
                                        GithubEmailEnrichingOAuth2UserService.GITHUB_REGISTRATION_ID)
                                != null,
                email);
    }
}
