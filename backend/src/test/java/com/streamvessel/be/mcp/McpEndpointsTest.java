package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

/** Which shape a request gets, decided by the host it arrived at. The HTTP side is McpOAuthFlowTest's. */
class McpEndpointsTest {

    private static final McpEndpoints DEDICATED = endpoints("https://mcp.example.com/");

    @Test
    void theDedicatedHostIsMatchedOnSchemeHostAndPort() {
        assertThat(DEDICATED.resource(request("https", "MCP.example.com", 443))).isEqualTo("https://mcp.example.com");
        assertThat(DEDICATED.protectedResourceMetadata(request("https", "mcp.example.com", 443)))
                .isEqualTo("https://mcp.example.com/.well-known/oauth-protected-resource");

        // Spelled with its default port and in capitals, it is still the same origin.
        assertThat(endpoints("HTTPS://MCP.example.com:443").resource(request("https", "mcp.example.com", 443)))
                .isEqualTo("https://mcp.example.com");

        // Not the dedicated host: each keeps its own /be/mcp.
        assertThat(DEDICATED.resource(request("http", "mcp.example.com", 80)))
                .isEqualTo("http://mcp.example.com/be/mcp");
        assertThat(DEDICATED.resource(request("https", "mcp.example.com", 8443)))
                .isEqualTo("https://mcp.example.com:8443/be/mcp");
        assertThat(DEDICATED.resource(request("https", "app.example.com", 443)))
                .isEqualTo("https://app.example.com/be/mcp");
    }

    @Test
    void blankTurnsTheDedicatedHostOff() {
        McpEndpoints off = endpoints("");

        assertThat(off.resource(request("https", "mcp.example.com", 443))).isEqualTo("https://mcp.example.com/be/mcp");
    }

    @Test
    void theDedicatedHostMustBeABareOrigin() {
        for (String url : List.of(
                "mcp.example.com",
                "htps://mcp.example.com",
                "https://mcp.example.com/mcp",
                "https://mcp.example.com/?x=1",
                "\"https://mcp.example.com\"")) {
            assertThatThrownBy(() -> endpoints(url))
                    .as(url)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("app.mcp.public-url");
        }
    }

    private static McpEndpoints endpoints(String publicUrl) {
        return new McpEndpoints(McpTestProperties.publicUrl(publicUrl), "https://app.example.com", "/be");
    }

    private static MockHttpServletRequest request(String scheme, String host, int port) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/be/mcp");
        request.setScheme(scheme);
        request.setServerName(host);
        request.setServerPort(port);
        request.setContextPath("/be");
        return request;
    }
}
