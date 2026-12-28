package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizedClientRepository;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * A worker-only process has no login surface: {@link NoLoginSecurityConfig} denies everything
 * outright, with no redirect to challenge into, and {@link ManagementSecurityConfig} serves actuator
 * exactly as on the server role.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("worker")
// The test tier's application.properties shadows the main one, so it doesn't carry the poll
// interval or the metrics exposure production gets unconditionally from the real base file.
@TestPropertySource(
        properties = {"transfer.worker.poll-interval=1s", "management.endpoints.web.exposure.include=health,metrics"})
@DisabledInAotMode
class WorkerRoleContextTest {

    @Autowired
    private WebApplicationContext context;

    private MockMvc mockMvc() {
        // Boot 4.1 has no @AutoConfigureMockMvc on this classpath — build it manually.
        return MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
    }

    @Test
    void healthAndMetricsAreReachableAnonymously() throws Exception {
        mockMvc().perform(get("/actuator/health")).andExpect(status().isOk());
        mockMvc().perform(get("/actuator/metrics")).andExpect(status().isOk());
    }

    @Test
    void anyOtherExposedActuatorPathIsDenied() throws Exception {
        // The links index is exposed but is neither health nor metrics: ManagementSecurityConfig
        // refuses it, so widening the permit beyond those two fails here.
        mockMvc().perform(get("/actuator")).andExpect(status().isForbidden());
    }

    @Test
    void aNormalApplicationPathIsDeniedRatherThanChallenged() throws Exception {
        // 403, not a redirect to /login: there is no login surface for a worker to redirect into.
        mockMvc().perform(get("/api/s3/connections")).andExpect(status().isForbidden());
    }

    @Test
    void theLoginChainsBeansAreAbsent() {
        assertThat(context.getBeanNamesForType(ClientRegistrationRepository.class))
                .isEmpty();
        assertThat(context.getBeanNamesForType(OAuth2AuthorizedClientRepository.class))
                .isEmpty();
    }
}
