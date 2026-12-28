package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The server and worker profiles are roles, and roles have to compose: staging runs
 * {@code server,worker} in one container, a transfer worker runs {@code worker} alone with no API to
 * reach. That rests on one property living in exactly one place, which is easy to undo by accident
 * and silent once undone - a worker would quietly begin serving the whole API, or staging would
 * quietly stop serving it, depending only on which profile was listed last.
 *
 * Read from src/main/resources rather than the classpath on purpose: the test tier ships its own
 * application.properties, which shadows the real one, so a classpath read would assert against H2
 * settings and pass no matter what production says.
 */
class RoleProfileTest {

    private static Properties mainResource(String name) throws IOException {
        Properties properties = new Properties();
        try (Reader reader = Files.newBufferedReader(Path.of("src/main/resources", name))) {
            properties.load(reader);
        }
        return properties;
    }

    @Test
    @DisplayName("a process that names no profile still serves the API")
    void theDefaultProfileIsServer() throws IOException {
        assertThat(mainResource("application.properties").getProperty("spring.profiles.default"))
                .isEqualTo("server");
    }

    @Test
    @DisplayName("dev carries the server role, since an active profile replaces the default rather than adding to it")
    void devCarriesTheServerRole() throws IOException {
        assertThat(mainResource("application.properties").getProperty("spring.profiles.group.dev"))
                .isEqualTo("server");
    }

    @Test
    @DisplayName("the Docker build's AOT training boot carries the server role too")
    void trainingCarriesTheServerRole() throws IOException {
        assertThat(mainResource("application.properties").getProperty("spring.profiles.group.training"))
                .isEqualTo("server");
    }

    @Test
    @DisplayName("the API port is off unless the server role turns it on")
    void theApiPortIsOffByDefaultAndOnUnderServer() throws IOException {
        assertThat(mainResource("application.properties").getProperty("server.port"))
                .isEqualTo("-1");
        assertThat(mainResource("application-server.properties").getProperty("server.port"))
                .isEqualTo("${PORT:8080}");
    }

    @Test
    @DisplayName("the worker role never names a port, which is what lets the two roles compose")
    void theWorkerRoleLeavesThePortToTheServerRole() throws IOException {
        assertThat(mainResource("application-worker.properties")).doesNotContainKey("server.port");
        assertThat(mainResource("application-worker.properties").getProperty("transfer.worker.enabled"))
                .isEqualTo("true");
    }

    @Test
    @DisplayName("the login surface belongs to the server role, not the base file every role loads")
    void theLoginSurfaceBelongsToTheServerRole() throws IOException {
        assertThat(mainResource("application.properties"))
                .doesNotContainKey("spring.security.oauth2.client.registration.google.client-id")
                .doesNotContainKey("spring.security.oauth2.client.registration.github.client-id");
    }

    @Test
    @DisplayName("each hyphenated provider key reads the variable the docs name")
    void hyphenatedProviderKeysReadTheirDocumentedVariables() throws IOException {
        // Relaxed binding reads PROVIDER_STORAGE_HOSTS as provider.storage.hosts, not storage-hosts.
        Properties base = mainResource("application.properties");
        assertThat(base.getProperty("provider.storage-hosts")).isEqualTo("${PROVIDER_STORAGE_HOSTS:}");
        assertThat(base.getProperty("provider.branding.logo-url")).isEqualTo("${PROVIDER_BRANDING_LOGO_URL:}");
        assertThat(base.getProperty("provider.branding.console-url")).isEqualTo("${PROVIDER_BRANDING_CONSOLE_URL:}");
    }

    @Test
    @DisplayName("the server role declares no OAuth2 registration, so an install can run without social login")
    void theServerRoleDeclaresNoRegistration() throws IOException {
        // Any key under a registration declares it, and Boot refuses one with no client id, so a
        // scope here would keep a provider's dedicated install (no Google, no GitHub) from starting.
        assertThat(mainResource("application-server.properties").stringPropertyNames())
                .noneMatch(key -> key.startsWith("spring.security.oauth2.client.registration"));
    }

    @Test
    @DisplayName("the server role sets no blank credential, which a profile group would impose on dev's own")
    void theServerRoleNeverBlanksACredential() throws IOException {
        Properties serverRole = mainResource("application-server.properties");
        assertThat(serverRole.stringPropertyNames())
                .filteredOn(key -> key.startsWith("spring.security.oauth2.client.registration"))
                .allSatisfy(key -> assertThat(serverRole.getProperty(key)).isNotBlank());
    }

    @Test
    @DisplayName("the worker role never declares OAuth2 client registrations either")
    void theWorkerRoleDeclaresNoOAuthRegistrations() throws IOException {
        assertThat(mainResource("application-worker.properties").stringPropertyNames())
                .noneMatch(key -> key.startsWith("spring.security.oauth2.client.registration"));
    }
}
