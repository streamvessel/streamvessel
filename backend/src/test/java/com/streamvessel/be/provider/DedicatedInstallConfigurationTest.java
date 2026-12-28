package com.streamvessel.be.provider;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.util.OptionalBean;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.MediaType;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

/** Resolving a bucket from a provider's console exists only in a provider's dedicated install. */
class DedicatedInstallConfigurationTest {

    @Test
    void theSharedInstallAnswers404BeforeTheHandler() throws Exception {
        var switchedOff = new DedicatedInstallConfiguration(
                        TestProviderProperties.SHARED_INSTALL, bridgeSettings(), new MockEnvironment())
                .federatedBucketResolveSwitchedOff();
        assertThat(switchedOff.isEnabled()).isTrue();
        // Only the console's route, so the connections' own routes stay on.
        assertThat(switchedOff.getUrlPatterns()).containsExactly("/api/s3/connections/federated/*");

        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(new ServesEverything())
                .addFilter(switchedOff.getFilter(), switchedOff.getUrlPatterns().toArray(new String[0]))
                .build();

        mockMvc.perform(post(DedicatedInstallConfiguration.FEDERATED_BUCKETS + "/resolve")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"bucket\":\"photos\"}"))
                .andExpect(status().isNotFound())
                .andExpect(content().json("{\"error\":\"not_found\"}"));
    }

    @Test
    void aDedicatedInstallServesIt() {
        var switchedOff = new DedicatedInstallConfiguration(
                        TestProviderProperties.dedicated("https://s3.provider.test"),
                        bridgeSettings(),
                        new MockEnvironment()
                                .withProperty("app.enterprise.enabled", "true")
                                .withProperty("app.auth.email-login.enabled", "false"))
                .federatedBucketResolveSwitchedOff();

        assertThat(switchedOff.isEnabled()).isFalse();
    }

    /** Would answer the route, so a 404 can only be the filter's. */
    @RestController
    static class ServesEverything {
        @PostMapping("/**")
        String served() {
            return "served";
        }
    }

    private static ObjectProvider<BridgeSettingsCheck> bridgeSettings() {
        return OptionalBean.of(BridgeSettingsCheck.class, (provider, problems) -> {});
    }
}
