package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import jakarta.servlet.ServletContext;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/** A relayed link works with no session and no CSRF token, and its chain opens nothing else. */
@SpringBootTest(classes = StreamVesselApplication.class)
@DisabledInAotMode
class AzureRelayChainTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private FilterChainProxy filterChainProxy;

    @Autowired
    private ServletContext servletContext;

    /** The login chain would have answered 403 for the missing CSRF token. */
    @Test
    void anAnonymousUploadWithoutCsrfReachesTheController() throws Exception {
        MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build()
                .perform(put("/azure/blob/made-up").content("x"))
                .andExpect(status().isNotFound());
    }

    @Test
    void answersTheWebAppOnAnotherOriginThanLinksAreMadeFor() throws Exception {
        MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build()
                .perform(options("/azure/blob/made-up")
                        .header("Origin", "https://second.example.test")
                        .header("Access-Control-Request-Method", "PUT")
                        .header("Access-Control-Request-Headers", "x-ms-blob-type,content-type"))
                .andExpect(status().isOk())
                .andExpect(header().string("Access-Control-Allow-Origin", "*"))
                .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"));
    }

    @Test
    void theChainClaimsTheRelayAndNothingElse() {
        SecurityFilterChain relay = filterChainProxy.getFilterChains().stream()
                .filter(chain -> chain.matches(request("/azure/blob/token")))
                .findFirst()
                .orElseThrow();

        for (String other : List.of("/azure", "/api/s3/connections", "/api/s3/object", "/auth")) {
            assertThat(relay.matches(request(other))).as(other).isFalse();
        }
    }

    private MockHttpServletRequest request(String uri) {
        return new MockHttpServletRequest(servletContext, "PUT", uri);
    }
}
