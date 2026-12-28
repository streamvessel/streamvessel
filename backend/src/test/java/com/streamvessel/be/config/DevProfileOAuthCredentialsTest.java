package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.config.ConfigDataEnvironmentPostProcessor;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;

/**
 * Local dev runs under the dev profile, which picks up the server role through a profile group.
 * Group members are accepted after the profile that named them, so application-server.properties is
 * read after application-dev.properties and wins any key both set - which is why the server role
 * must not give credentials blank defaults.
 *
 * Reads src/main/resources rather than the classpath: the test tier ships its own
 * application.properties, so a classpath probe would measure the fixture instead of what a
 * developer actually runs.
 */
class DevProfileOAuthCredentialsTest {

    private static String resolve(String property, String... profiles) {
        StandardEnvironment environment = new StandardEnvironment();
        environment
                .getPropertySources()
                .addFirst(new MapPropertySource(
                        "mainResources", Map.of("spring.config.location", "file:./src/main/resources/")));
        ConfigDataEnvironmentPostProcessor.applyTo(environment, null, null, profiles);
        return environment.getProperty(property);
    }

    @Test
    @DisplayName("the server role does not blank out a credential the dev profile set")
    void devKeepsItsOwnGoogleCredentials() {
        assumeTrue(
                Files.exists(Path.of("src/main/resources/application-dev.properties")),
                "no local dev profile on this machine");
        assertThat(resolve("spring.security.oauth2.client.registration.google.client-id", "dev"))
                .isNotEmpty();
    }
}
