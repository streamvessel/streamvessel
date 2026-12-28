package com.streamvessel.be.zoom.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import jakarta.servlet.ServletContext;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * Zoom's servers post with no session and no CSRF token, so the webhook needs a chain of its own;
 * that chain must claim the webhook path and nothing else. On this tier no Zoom app is configured,
 * so a request that gets through the chain reaches the controller's 404, where the login chain
 * would have answered 403 for the missing CSRF token.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@DisabledInAotMode
class ZoomWebhookChainTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private FilterChainProxy filterChainProxy;

    @Autowired
    private ServletContext servletContext;

    @Test
    void anAnonymousPostWithoutCsrfReachesTheController() throws Exception {
        MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build()
                .perform(post("/zoom/webhook/company")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"event\":\"endpoint.url_validation\"}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void theChainClaimsTheWebhookAndNothingElse() {
        SecurityFilterChain first = firstChainFor("POST", "/zoom/webhook/personal");

        for (String other : List.of("/api/zoom/availability", "/zoom", "/api/s3/connections", "/auth")) {
            assertThat(first.matches(request("POST", other))).as(other).isFalse();
        }
    }

    private SecurityFilterChain firstChainFor(String method, String uri) {
        MockHttpServletRequest request = request(method, uri);
        return filterChainProxy.getFilterChains().stream()
                .filter(chain -> chain.matches(request))
                .findFirst()
                .orElseThrow();
    }

    private MockHttpServletRequest request(String method, String uri) {
        return new MockHttpServletRequest(servletContext, method, uri);
    }
}
