package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.boot.env.PropertiesPropertySourceLoader;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;

/**
 * The production file ends with a {@code dev}-only document that lets dev reach MiniStack.
 * Test resources shadow this file, so no context test loads it; only the Docker build's training
 * boot did, and a malformed separator there turned the whole file into a dev-only document. This
 * reads the file the way Spring Boot splits it.
 */
class StorageEndpointConfigurationTest {

    private static final String KEY = "app.storage.allow-private-endpoints";

    @Test
    void privateEndpointsAreRefusedByDefaultAndAllowedOnlyForDev() throws IOException {
        List<PropertySource<?>> documents = new PropertiesPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.properties"));

        assertThat(documents).hasSize(2);
        PropertySource<?> main = documents.get(0);
        PropertySource<?> dev = documents.get(1);
        assertThat(main.getProperty("spring.config.activate.on-profile")).isNull();
        assertThat(main.getProperty("app.web-app.origins")).isNotNull();
        assertThat(main.getProperty(KEY)).isEqualTo("${APP_STORAGE_ALLOW_PRIVATE_ENDPOINTS:false}");
        assertThat(dev.getProperty("spring.config.activate.on-profile")).isEqualTo("dev");
        assertThat(dev.getProperty(KEY)).isEqualTo("true");
    }
}
