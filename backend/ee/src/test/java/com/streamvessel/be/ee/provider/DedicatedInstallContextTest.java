package com.streamvessel.be.ee.provider;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.EnterpriseNotice;
import com.streamvessel.be.ee.provider.rustfs.RustFsStorageFacts;
import com.streamvessel.be.install.InstallConfigController;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * A dedicated install with no other login and every optional feature off: each feature answers 404,
 * signed in or not, and the web app reads the provider's sign-in mode and branding.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles({"server", "dedicated-install"})
// user() leaves the cached context's security repositories mutated (docs/testing.md); this context
// is used by this class alone.
@DirtiesContext
@DisabledInAotMode
class DedicatedInstallContextTest {

    @Autowired
    private WebApplicationContext context;

    private MockMvc mockMvc;

    /**
     * MockMvc runs no servlet filter registration of its own, so the ones the container would run
     * ahead of Spring Security, the switch-offs among them, are mounted here as registered.
     */
    @BeforeEach
    void mountTheFiltersAheadOfSpringSecurity() {
        // Boot 4.1 has no @AutoConfigureMockMvc on this classpath — build it manually.
        var builder = MockMvcBuilders.webAppContextSetup(context);
        for (FilterRegistrationBean<?> registration :
                context.getBeansOfType(FilterRegistrationBean.class).values()) {
            if (registration.isEnabled() && registration.getOrder() == Ordered.HIGHEST_PRECEDENCE) {
                builder.addFilter(
                        registration.getFilter(), registration.getUrlPatterns().toArray(new String[0]));
            }
        }
        mockMvc = builder.apply(SecurityMockMvcConfigurers.springSecurity()).build();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "/api/s3/shares",
                "/api/s3/shares/received/pending",
                "/api/public-links",
                "/public/links/some-token",
                "/public/links/some-token/list",
                "/api/mcp/tokens",
                "/api/mcp/oauth/clients/some-client",
                "/api/mcp/oauth/trusted-redirect-uris",
                "/mcp",
                "/mcp/connect",
                "/oauth/authorize",
                "/.well-known/oauth-authorization-server",
                "/.well-known/oauth-protected-resource/mcp",
                "/oauth2/par",
                "/api/ingest/agents",
                "/api/webhooks",
                "/api/s3/object/multipart/uploads",
                "/api/s3/object/multipart/uploads/parts",
                "/api/s3/object/bucket/exposure",
                "/api/s3/object/bucket/size",
                "/api/s3/object/bucket/metrics",
                "/api/zoom/connections",
                "/api/webex/connections",
            })
    void aSwitchedOffFeatureIsAbsentToEveryone(String path) throws Exception {
        mockMvc.perform(get(path)).andExpect(status().isNotFound());
        mockMvc.perform(get(path).with(user("someone@provider.test"))).andExpect(status().isNotFound());
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "/api/s3/shares",
                "/api/public-links",
                "/api/public-links/added",
                "/api/mcp/tokens",
                "/mcp",
                "/oauth/token",
                "/oauth/register",
                "/oauth2/device_authorization",
                "/ingest/uploads",
                "/api/webhooks",
                "/api/zoom/connections",
                "/api/webex/connections"
            })
    void aSwitchedOffFeatureTakesNoWrite(String path) throws Exception {
        mockMvc.perform(post(path)
                        .with(user("someone@provider.test"))
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isNotFound());
    }

    @ParameterizedTest
    @ValueSource(strings = {"/auth/otp/request", "/auth/otp/verify", "/auth/token/otp/request", "/auth/token/otp"})
    void emailLoginIsOff(String path) throws Exception {
        mockMvc.perform(post(path)
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"someone@provider.test\"}"))
                .andExpect(status().isNotFound());
    }

    @ParameterizedTest
    @ValueSource(strings = {"google", "github"})
    void socialLoginIsOff(String registration) throws Exception {
        mockMvc.perform(get("/oauth2/authorization/" + registration)).andExpect(status().isNotFound());
    }

    @Test
    void theWebAppReadsTheProviderBeforeSignIn() throws Exception {
        mockMvc.perform(get(InstallConfigController.PATH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.dedicated").value(true))
                .andExpect(jsonPath("$.branding.name").value("Example Storage"))
                .andExpect(jsonPath("$.branding.logoUrl").value("https://console.provider.test/logo.svg"))
                .andExpect(jsonPath("$.branding.colors.primary").value("#1a73e8"))
                .andExpect(jsonPath("$.branding.colors.accent").value("#fbbc04"))
                .andExpect(jsonPath("$.branding.consoleUrl").value("https://console.provider.test/buckets"))
                .andExpect(jsonPath("$.signIn.mode").value("console-session"))
                .andExpect(jsonPath("$.signIn.google").value(false))
                .andExpect(jsonPath("$.signIn.github").value(false))
                .andExpect(jsonPath("$.signIn.email").value(false))
                .andExpect(jsonPath("$.features.sharing").value(false))
                .andExpect(jsonPath("$.features.publicLinks").value(false))
                .andExpect(jsonPath("$.features.mcp").value(false))
                .andExpect(jsonPath("$.features.logIngest").value(false))
                .andExpect(jsonPath("$.features.automations").value(false))
                .andExpect(jsonPath("$.features.zoom.personal").value(false))
                .andExpect(jsonPath("$.features.zoom.company").value(false))
                .andExpect(jsonPath("$.features.webex.personal").value(false))
                .andExpect(jsonPath("$.features.webex.company").value(false))
                .andExpect(jsonPath("$.features.connectionReports").value(false))
                .andExpect(jsonPath("$.features.maintenance").value(false))
                .andExpect(jsonPath("$.features.shareHistory").value(false));
    }

    // Older apps ask before offering the connector, and say "not set up" rather than show an error.
    @ParameterizedTest
    @ValueSource(strings = {"/api/zoom/availability", "/api/webex/availability"})
    void aSwitchedOffConnectorStillAnswersItsAvailabilityWithNoKind(String path) throws Exception {
        mockMvc.perform(get(path).with(user("someone@provider.test")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.personal").value(false))
                .andExpect(jsonPath("$.company").value(false));
    }

    @Test
    void whatStaysOnStillAsksForSignIn() throws Exception {
        mockMvc.perform(get("/api/s3/connections")).andExpect(status().isUnauthorized());
    }

    /** The provider console's bucket link is served here, behind sign-in like any other call. */
    @Test
    void openingABucketFromTheConsoleIsServed() throws Exception {
        mockMvc.perform(post("/api/s3/connections/federated/resolve")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"bucket\":\"photos\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void theProvidersOwnStorageFactsReplaceTheUnknownOnes() {
        assertThat(context.getBean(ProviderStorageFacts.class)).isInstanceOf(RustFsStorageFacts.class);
        assertThat(context.getBeanNamesForType(EnterpriseNotice.class)).hasSize(1);
    }
}
