package com.streamvessel.be.mcp.transport;

import com.streamvessel.be.mcp.McpProperties;
import io.modelcontextprotocol.json.jackson3.JacksonMcpJsonMapper;
import org.springframework.ai.mcp.server.common.autoconfigure.properties.McpServerStreamableHttpProperties;
import org.springframework.ai.mcp.server.webmvc.transport.WebMvcStreamableServerTransportProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.json.JsonMapper;

/**
 * Replaces the auto-configured streamable transport only to switch on idle-session eviction, which
 * Spring AI 2.0.1 exposes through no property. The other settings restate
 * {@code McpServerStreamableHttpWebMvcAutoConfiguration} exactly. See docs/design-notes/mcp-server.md,
 * Session lifetime.
 *
 * Requires the streamable transport to be on: {@code McpServerStreamableHttpProperties} is registered
 * only by that auto-configuration, so turning the MCP server off or switching its protocol fails
 * startup here until this class goes too.
 */
@Configuration
public class McpTransportConfig {

    @Bean
    WebMvcStreamableServerTransportProvider mcpStreamableTransport(
            @Qualifier("mcpServerJsonMapper") JsonMapper jsonMapper,
            McpServerStreamableHttpProperties streamableProperties,
            McpProperties mcpProperties) {
        return WebMvcStreamableServerTransportProvider.builder()
                .jsonMapper(new JacksonMcpJsonMapper(jsonMapper))
                .mcpEndpoint(streamableProperties.getMcpEndpoint())
                .keepAliveInterval(streamableProperties.getKeepAliveInterval())
                .disallowDelete(streamableProperties.isDisallowDelete())
                .sessionIdleTimeout(mcpProperties.session().endAfterIdle())
                .build();
    }
}
