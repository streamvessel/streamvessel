package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class McpRootsNoticeFilterTest {

    private static final String ROOTS_NOTICE = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/roots/list_changed\"}";

    private final McpRootsNoticeFilter filter = new McpRootsNoticeFilter();
    private final MockHttpServletResponse response = new MockHttpServletResponse();
    private final MockFilterChain chain = new MockFilterChain();

    @Test
    void theRootsNoticeIsAccepted202AndNeverReachesTheTransport() throws Exception {
        filter.doFilter(post(ROOTS_NOTICE), response, chain);

        assertThat(response.getStatus()).isEqualTo(HttpStatus.ACCEPTED.value());
        assertThat(chain.getRequest()).as("the transport would answer it 500").isNull();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}",
                "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"notifications/roots/list_changed\"}",
                "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}",
                "not json"
            })
    void anyOtherBodyReachesTheTransportIntact(String body) throws Exception {
        filter.doFilter(post(body), response, chain);

        assertThat(chain.getRequest()).isNotNull();
        assertThat(chain.getRequest().getInputStream().readAllBytes())
                .asString(StandardCharsets.UTF_8)
                .isEqualTo(body);
    }

    @Test
    void aLargeBodyPassesThroughUnread() throws Exception {
        MockHttpServletRequest request = post(ROOTS_NOTICE + " ".repeat(McpRootsNoticeFilter.MAX_INSPECTED_BYTES));

        filter.doFilter(request, response, chain);

        assertThat(chain.getRequest()).isSameAs(request);
    }

    private static MockHttpServletRequest post(String body) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/mcp");
        request.setContentType("application/json");
        request.setContent(body.getBytes(StandardCharsets.UTF_8));
        return request;
    }
}
