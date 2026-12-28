package com.streamvessel.be.config;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * The packaged-client token endpoints are the mirror image of the OTP ones: anonymous AND
 * CSRF-exempt, because they plant nothing in the browser and hand the token only to the caller
 * that can read the response.
 *
 * <p>The no-session half of that claim lives in {@link ClientTokenSessionInvarianceTest} — see the
 * note there for why it cannot be asserted in this class.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
class ClientTokenEndpointSecurityTest {

    @Autowired
    private WebApplicationContext context;

    private MockMvc mockMvc() {
        // Boot 4.1 has no @AutoConfigureMockMvc on this classpath — build it manually.
        return MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
    }

    @Test
    void otpRequestIsAllowedAnonymouslyWithoutACsrfToken() throws Exception {
        mockMvc()
                .perform(post("/auth/token/otp/request")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\"}"))
                .andExpect(status().isAccepted());
    }

    @Test
    void otpVerifyIsAllowedAnonymouslyWithoutACsrfTokenAndRejectsABadCode() throws Exception {
        mockMvc()
                .perform(post("/auth/token/otp")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\",\"code\":\"000000\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void revokeWithoutABearerIsRejected() throws Exception {
        // Bearer-less, so the catch-all chain claims it and CsrfFilter answers before authorization
        // ever runs — the 403 is what a cross-site DELETE would get.
        mockMvc().perform(delete("/auth/token")).andExpect(status().isForbidden());
        // Past CSRF, /auth/** still demands authentication, which no client token supplied.
        mockMvc().perform(delete("/auth/token").with(csrf())).andExpect(status().isUnauthorized());
    }

    /**
     * A logged-in web session satisfies the catch-all chain's {@code /auth/**} authenticated()
     * rule, so it reaches the handler carrying a principal that is not a client token. There is
     * nothing to revoke, and casting blindly made that an unhandled 500.
     *
     * <p>The session is planted the way {@code AuthController.establishSession} plants it rather
     * than with {@code .with(user(...))}, whose post-processor swaps the application context's
     * shared SecurityContextRepository for a test one and leaves it swapped.
     */
    @Test
    void revokeWithASessionRatherThanAClientTokenIsRejected() throws Exception {
        SecurityContext securityContext = SecurityContextHolder.createEmptyContext();
        securityContext.setAuthentication(UsernamePasswordAuthenticationToken.authenticated(
                "user@example.com", null, List.of(new SimpleGrantedAuthority("ROLE_USER"))));
        MockHttpSession session = new MockHttpSession();
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY, securityContext);

        mockMvc().perform(delete("/auth/token").with(csrf()).session(session)).andExpect(status().isUnauthorized());
    }

    @Test
    void aMalformedEmailIsABadRequest() throws Exception {
        mockMvc()
                .perform(post("/auth/token/otp/request")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"nope\"}"))
                .andExpect(status().isBadRequest());
    }
}
