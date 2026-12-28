package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;

/** The MCP bearer reaches automations and nothing else on the account API. */
class WebhookBearerSecurityConfigTest {

    private static MockHttpServletRequest request(String path, String authorization) {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", path);
        request.setServletPath(path);
        if (authorization != null) {
            request.addHeader(HttpHeaders.AUTHORIZATION, authorization);
        }
        return request;
    }

    @Test
    void anMcpBearerOnTheAutomationsRoutesIsClaimed() {
        var matcher = WebhookBearerSecurityConfig.matcher();

        assertThat(matcher.matches(request("/api/webhooks", "Bearer svmcp_abc")))
                .isTrue();
        assertThat(matcher.matches(request("/api/webhooks/addresses", "bearer svmcpa_abc")))
                .isTrue();
    }

    @Test
    void nothingElseIsClaimed() {
        var matcher = WebhookBearerSecurityConfig.matcher();

        assertThat(matcher.matches(request("/api/s3/connections", "Bearer svmcp_abc")))
                .isFalse();
        assertThat(matcher.matches(request("/api/mcp/tokens", "Bearer svmcp_abc")))
                .isFalse();
        assertThat(matcher.matches(request("/api/webhooks", null))).isFalse();
        assertThat(matcher.matches(request("/api/webhooks", "Bearer svcs_abc"))).isFalse();
    }
}
