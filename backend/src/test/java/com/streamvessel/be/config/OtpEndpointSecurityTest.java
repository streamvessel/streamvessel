package com.streamvessel.be.config;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * The OTP endpoints must be anonymous but NOT CSRF-exempt: exempting them would let an attacker's
 * page POST their own credential and plant their session in the victim's browser (login CSRF).
 */
@SpringBootTest(classes = StreamVesselApplication.class)
class OtpEndpointSecurityTest {

    @Autowired
    private WebApplicationContext context;

    private MockMvc mockMvc() {
        // Boot 4.1 has no @AutoConfigureMockMvc on this classpath — build it manually.
        return MockMvcBuilders.webAppContextSetup(context)
                .apply(org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity())
                .build();
    }

    @Test
    void otpRequestIsRejectedWithoutACsrfToken() throws Exception {
        mockMvc()
                .perform(post("/auth/otp/request")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\"}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void otpRequestIsAllowedAnonymouslyWithACsrfToken() throws Exception {
        mockMvc()
                .perform(post("/auth/otp/request")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\"}"))
                .andExpect(status().isAccepted());
    }

    /** Verify is the endpoint that actually plants a session, so it is the one that matters most. */
    @Test
    void otpVerifyIsRejectedWithoutACsrfToken() throws Exception {
        mockMvc()
                .perform(post("/auth/otp/verify")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\",\"code\":\"123456\"}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void otpVerifyLinkIsRejectedWithoutACsrfToken() throws Exception {
        mockMvc()
                .perform(post("/auth/otp/verify-link")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"token\":\"some-token-value\"}"))
                .andExpect(status().isForbidden());
    }

    /**
     * These answered 400 while they existed — the client-side PKCE login that the extension's
     * backend-run OAuth flow replaces, both CSRF-exempt and session-planting. The assertion is
     * repointed at what replaced them rather than deleted.
     *
     * <p>Neither status is 404. Dropping the paths from the exempt list also drops them from
     * permitAll, and /auth/** is authenticated(), so an anonymous POST is refused twice over:
     * CsrfFilter runs before authorization and answers 403 on its own, and only once a token gets
     * past it does the authorization refusal show through as 401 — the /api/** entry point,
     * registered ahead of OAuth2LoginConfigurer.init(), being the delegating default.
     */
    @ParameterizedTest
    @ValueSource(strings = {"/auth/google", "/auth/github"})
    void theRetiredClientSidePkceEndpointsAreGone(String path) throws Exception {
        mockMvc()
                .perform(post(path).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isForbidden());

        mockMvc()
                .perform(post(path)
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized());
    }
}
