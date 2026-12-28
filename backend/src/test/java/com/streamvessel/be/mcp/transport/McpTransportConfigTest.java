package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpTestProperties;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.ai.mcp.server.common.autoconfigure.properties.McpServerStreamableHttpProperties;
import org.springframework.ai.mcp.server.webmvc.autoconfigure.McpServerStreamableHttpWebMvcAutoConfiguration;
import org.springframework.ai.mcp.server.webmvc.transport.WebMvcStreamableServerTransportProvider;
import tools.jackson.databind.json.JsonMapper;

/**
 * McpTransportConfig replaces upstream's transport bean, so it owns two promises: idle eviction is
 * actually switched on, and nothing else upstream would have set is lost. Both are read off the
 * built provider's fields, since the builder's settings have no getters. A renamed field fails here,
 * which is the point: it means upstream changed the transport and this wiring needs a fresh look.
 */
class McpTransportConfigTest {

    /** Null upstream and set here: the setting this config exists to add, and the sweep it starts. */
    private static final List<String> NOT_SETTINGS = List.of("sessionIdleTimeout", "idleSessionScheduler");

    private final JsonMapper jsonMapper = JsonMapper.builder().build();
    private final McpServerStreamableHttpProperties streamable = streamableProperties();
    private final McpProperties mcpProperties = McpTestProperties.defaults();

    private final WebMvcStreamableServerTransportProvider ours =
            new McpTransportConfig().mcpStreamableTransport(jsonMapper, streamable, mcpProperties);
    private final WebMvcStreamableServerTransportProvider upstream =
            new McpServerStreamableHttpWebMvcAutoConfiguration()
                    .webMvcStreamableServerTransportProvider(jsonMapper, streamable);

    @AfterEach
    void stopSchedulers() {
        ours.closeGracefully().block(Duration.ofSeconds(5));
        upstream.closeGracefully().block(Duration.ofSeconds(5));
    }

    @Test
    void theTransportEndsSessionsThatGoIdleForTheConfiguredTime() throws Exception {
        assertThat(field(upstream, "sessionIdleTimeout"))
                .as("control: upstream's own bean never ends an idle session, which is the leak")
                .isNull();
        assertThat(field(ours, "sessionIdleTimeout"))
                .as("without the timeout, every session that never sends DELETE stays until the next "
                        + "deploy and is pinged every keep-alive interval")
                .isEqualTo(mcpProperties.session().endAfterIdle());
    }

    @Test
    void everyOtherSettingMatchesTheTransportUpstreamWouldHaveBuilt() throws Exception {
        List<String> compared = new ArrayList<>();
        for (Field field : WebMvcStreamableServerTransportProvider.class.getDeclaredFields()) {
            if (Modifier.isStatic(field.getModifiers()) || NOT_SETTINGS.contains(field.getName())) {
                continue;
            }
            field.setAccessible(true);
            assertThat(describe(field.get(ours)))
                    .as(
                            "%s differs from the auto-configured transport: restate it in McpTransportConfig, "
                                    + "or this replacement silently drops an upstream setting",
                            field.getName())
                    .isEqualTo(describe(field.get(upstream)));
            compared.add(field.getName());
        }
        assertThat(compared)
                .as("upstream moved the transport's settings; this check no longer sees them")
                .contains("mcpEndpoint", "disallowDelete", "keepAliveScheduler", "maxSessions");
    }

    /** Plain values compare as themselves; collaborators by type, since each build makes its own. */
    private static Object describe(Object value) {
        if (value == null
                || value instanceof String
                || value instanceof Boolean
                || value instanceof Number
                || value instanceof Duration) {
            return value;
        }
        return value.getClass();
    }

    private static Object field(WebMvcStreamableServerTransportProvider provider, String name) throws Exception {
        Field field = WebMvcStreamableServerTransportProvider.class.getDeclaredField(name);
        field.setAccessible(true);
        return field.get(provider);
    }

    private static McpServerStreamableHttpProperties streamableProperties() {
        McpServerStreamableHttpProperties properties = new McpServerStreamableHttpProperties();
        properties.setMcpEndpoint("/mcp");
        properties.setKeepAliveInterval(Duration.ofSeconds(30));
        return properties;
    }
}
