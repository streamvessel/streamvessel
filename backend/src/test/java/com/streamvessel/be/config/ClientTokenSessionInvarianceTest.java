package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * Signing a packaged client in must establish no HttpSession. That is the entire reason
 * ClientTokenController exists rather than reusing {@code AuthController.establishSession}, which
 * plants the 14-day SPRING_SECURITY_CONTEXT session this design avoids — and reusing it would
 * leave every status code in ClientTokenEndpointSecurityTest unchanged.
 *
 * <p>Separate class, and not a couple of extra lines over there, because
 * {@code SecurityMockMvcRequestPostProcessors.csrf()} swaps the application context's
 * CookieCsrfTokenRepository for a session-backed test repository and leaves it swapped. The
 * context is cached and shared, so after any test anywhere calls csrf(), every later request in it
 * carries a session holding only a CSRF token — and a no-session assertion sharing that context
 * fails on the harness's session rather than the app's. Nothing here may call csrf(); the two
 * endpoints under test are CSRF-exempt and need no token. {@code @DirtiesContext} guarantees the
 * pristine context that makes the assertion mean what it says.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@DirtiesContext(classMode = DirtiesContext.ClassMode.BEFORE_CLASS)
class ClientTokenSessionInvarianceTest {

    @Autowired
    private WebApplicationContext context;

    private MockMvc mockMvc() {
        return MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
    }

    /** Read off the result, so a session planted while the filter chain unwinds is caught too. */
    @Test
    void exchangingACodePlantsNoSession() throws Exception {
        MvcResult result = mockMvc()
                .perform(post("/auth/token/otp")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\",\"code\":\"000000\"}"))
                .andExpect(status().isUnauthorized())
                .andReturn();

        assertThat(result.getRequest().getSession(false)).isNull();
    }

    @Test
    void requestingACodePlantsNoSession() throws Exception {
        MvcResult result = mockMvc()
                .perform(post("/auth/token/otp/request")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"user@example.com\"}"))
                .andExpect(status().isAccepted())
                .andReturn();

        assertThat(result.getRequest().getSession(false)).isNull();
    }
}
