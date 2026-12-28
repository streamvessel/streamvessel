package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class McpListeningStreamRefusalFilterTest {

    private final McpListeningStreamRefusalFilter filter = new McpListeningStreamRefusalFilter();
    private final MockHttpServletResponse response = new MockHttpServletResponse();
    private final MockFilterChain chain = new MockFilterChain();

    @ParameterizedTest
    @ValueSource(strings = {"GET", "HEAD"})
    void aStreamOpeningMethodIsAnswered405AndNeverReachesTheTransport(String method) throws Exception {
        filter.doFilter(new MockHttpServletRequest(method, "/mcp"), response, chain);

        assertThat(response.getStatus()).isEqualTo(HttpStatus.METHOD_NOT_ALLOWED.value());
        assertThat(response.getHeader(HttpHeaders.ALLOW)).isEqualTo(McpListeningStreamRefusalFilter.ALLOWED_METHODS);
        assertThat(chain.getRequest()).as("the transport would open the stream").isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"POST", "DELETE"})
    void everyOtherMethodPassesThrough(String method) throws Exception {
        filter.doFilter(new MockHttpServletRequest(method, "/mcp"), response, chain);

        assertThat(chain.getRequest()).isNotNull();
        assertThat(response.getStatus()).isEqualTo(HttpStatus.OK.value());
    }
}
