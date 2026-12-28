package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * {@code management.server.port} is the entire boundary that keeps actuator (health and metrics,
 * both anonymous, see {@code ManagementSecurityConfig}) off the public app port. Deleting the line, or setting it equal to the app's own port, collapses the two ports and
 * makes {@code /be/actuator/metrics} reachable anonymously on the public surface (verified
 * manually).
 *
 * <p>{@code ActuatorHealthE2ETest} / {@code ActuatorMetricsE2ETest} can't catch this: the e2e
 * profile restates {@code management.server.port=0} (test resources shadow the main properties
 * file), so those assertions keep passing even if this line is removed from prod. This test reads
 * the production file directly, the same approach as {@link ForwardedHeaderConfigurationTest}.
 *
 * <p>Deliberately does not assert the literal port value — only that it is present and distinct
 * from the app port — so it doesn't degenerate into a pure change-detector on an arbitrary number.
 */
class ManagementPortConfigurationTest {

    private static final Path PROD_PROPERTIES = Path.of("src/main/resources/application.properties");

    // Spring placeholder syntax ${ENV_VAR:default} — pulls out the default so a bare literal
    // value (no placeholder) still matches via the fallback in resolveDefault.
    private static final Pattern PLACEHOLDER_DEFAULT = Pattern.compile("\\$\\{[^:}]+:([^}]*)}");

    @Test
    void managementPortIsConfiguredAndDistinctFromTheAppPort() throws IOException {
        Properties props = loadProductionProperties();

        String managementPort = props.getProperty("management.server.port");
        assertThat(managementPort)
                .as("management.server.port must be set, or actuator (incl. metrics) shares the public app port")
                .isNotBlank();

        // server.port isn't overridden in this file, so Spring Boot's own default (8080) applies.
        String appPort = resolveDefault(props.getProperty("server.port", "8080"));

        assertThat(resolveDefault(managementPort))
                .as("management port must differ from the app port, or actuator becomes reachable on the public port")
                .isNotEqualTo(appPort);
    }

    private static String resolveDefault(String value) {
        Matcher matcher = PLACEHOLDER_DEFAULT.matcher(value);
        return matcher.matches() ? matcher.group(1) : value;
    }

    private static Properties loadProductionProperties() throws IOException {
        assertThat(PROD_PROPERTIES)
                .as("production application.properties must be readable at %s", PROD_PROPERTIES.toAbsolutePath())
                .isRegularFile();
        Properties props = new Properties();
        try (InputStream in = Files.newInputStream(PROD_PROPERTIES)) {
            props.load(in);
        }
        return props;
    }
}
