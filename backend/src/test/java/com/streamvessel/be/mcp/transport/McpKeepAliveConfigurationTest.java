package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import org.junit.jupiter.api.Test;
import org.springframework.ai.mcp.server.common.autoconfigure.properties.McpServerStreamableHttpProperties;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;

/**
 * Without a keep-alive the server never writes to an idle {@code GET /mcp}, and Tomcat only learns
 * that the peer vanished on its next write — so the async context and the connection stay pinned
 * for the life of the process. Nothing else fails when the key is dropped: the transport
 * simply schedules no pings.
 *
 * <p>Each file is bound through upstream's own {@code @ConfigurationProperties} class, so a key that
 * is misspelled, retyped or renamed upstream fails here rather than silently binding nothing. All
 * three files are read off disk because the classpath only ever carries one of them — test
 * resources shadow the main file rather than merging with it.
 */
class McpKeepAliveConfigurationTest {

    private static final Duration KEEP_ALIVE = Duration.ofSeconds(30);
    private static final List<Path> TIERS = List.of(
            Path.of("src/main/resources/application.properties"),
            Path.of("src/test/resources/application.properties"),
            Path.of("src/test/resources/application-e2e.properties"));

    @Test
    void everyTierSchedulesKeepAlivePingsOnTheStreamableTransport() throws IOException {
        for (Path tier : TIERS) {
            assertThat(streamableProperties(tier).getKeepAliveInterval())
                    .as(
                            "%s leaves the streamable transport without a keep-alive interval, so an "
                                    + "abandoned listening stream is never detected",
                            tier)
                    .isEqualTo(KEEP_ALIVE);
        }
    }

    private static McpServerStreamableHttpProperties streamableProperties(Path file) throws IOException {
        assertThat(file)
                .as("properties must be readable at %s — binding nothing proves nothing", file.toAbsolutePath())
                .isRegularFile();
        Properties properties = new Properties();
        try (InputStream in = Files.newInputStream(file)) {
            properties.load(in);
        }
        Map<String, Object> source = new HashMap<>();
        properties.forEach((key, value) -> source.put((String) key, value));
        return new Binder(new MapConfigurationPropertySource(source))
                .bind(McpServerStreamableHttpProperties.CONFIG_PREFIX, McpServerStreamableHttpProperties.class)
                .orElseGet(McpServerStreamableHttpProperties::new);
    }
}
