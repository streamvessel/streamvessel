package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;
import org.junit.jupiter.api.Test;

/**
 * Behind an ingress the Tomcat {@code RemoteIpValve} rewrites the request scheme and
 * host from {@code X-Forwarded-Proto} / {@code X-Forwarded-Host}, so Spring builds the OAuth2
 * {@code redirect_uri} (and every absolute URL) for whichever domain the user arrived on. Deleting
 * these two keys pins the app to the container's own host and breaks login on both domains.
 *
 * {@code OAuth2RedirectUriE2ETest} proves that behaviour, but it reads the e2e profile's own copy
 * of these keys — test resources shadow the main properties file — so it cannot catch their removal
 * from the production {@code application.properties}. This test guards that file directly, by reading
 * it off disk rather than through the (shadowed) classpath.
 */
class ForwardedHeaderConfigurationTest {

    private static final Path PROD_PROPERTIES = Path.of("src/main/resources/application.properties");

    @Test
    void productionPropertiesEnableTheRemoteIpValve() throws IOException {
        Properties props = loadProductionProperties();

        // Presence of these two keys (with text) is what registers the RemoteIpValve in Spring Boot.
        assertThat(props.getProperty("server.tomcat.remoteip.remote-ip-header"))
                .as("client-IP header — enables the RemoteIpValve so the real host/scheme are honoured")
                .isEqualTo("x-forwarded-for");
        assertThat(props.getProperty("server.tomcat.remoteip.protocol-header"))
                .as("scheme header — makes the OAuth2 redirect_uri resolve to https, not http")
                .isEqualTo("x-forwarded-proto");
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
