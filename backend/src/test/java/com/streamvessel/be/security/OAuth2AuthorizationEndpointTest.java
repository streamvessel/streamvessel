package com.streamvessel.be.security;

import static org.hamcrest.Matchers.containsString;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

@SpringBootTest
@DisabledInAotMode
class OAuth2AuthorizationEndpointTest {

    @Autowired
    private WebApplicationContext context;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(springSecurity())
                .build();
    }

    /**
     * Regression: a provider id without a configured client registration (originally github,
     * which is registered now) must resolve to 404, not a 500 stack trace.
     */
    @Test
    void unknownProviderRespondsNotFound() throws Exception {
        mockMvc.perform(get("/oauth2/authorization/unknown-provider")).andExpect(status().isNotFound());
    }

    @Test
    void knownProviderRedirectsToAuthorizationServer() throws Exception {
        mockMvc.perform(get("/oauth2/authorization/google"))
                .andExpect(status().is3xxRedirection())
                .andExpect(header().string("Location", containsString("accounts.google.com")));
    }

    /**
     * A callback the sign-in cannot finish, here one whose session is gone, goes to the web app's
     * sign-in page with an error, not the framework's generated login page.
     */
    @Test
    void aFailedCallbackGoesBackToTheWebAppsSignIn() throws Exception {
        mockMvc.perform(get("/login/oauth2/code/google").param("code", "c").param("state", "s"))
                .andExpect(status().is3xxRedirection())
                .andExpect(header().string("Location", "/login?error=sign_in_failed"));
    }

    /** Declining at the provider comes back as an error; the client waiting for it is told. */
    @ParameterizedTest
    @ValueSource(strings = {"http://127.0.0.1:49152/callback", "https://unit-test-extension.chromiumapp.org/"})
    void aFailedPackagedClientSignInGoesBackToItsCallback(String callback) throws Exception {
        mockMvc.perform(get("/login/oauth2/code/google")
                        .param("error", "access_denied")
                        .param("state", packagedState(callback)))
                .andExpect(status().is3xxRedirection())
                .andExpect(header().string("Location", callback + "?error=sign_in_failed"));
    }

    /** The state can be forged; the web app must not open in the client's window either. */
    @Test
    void aFailedSignInIsNeverSentToACallbackThatIsNotAllowed() throws Exception {
        mockMvc.perform(get("/login/oauth2/code/google")
                        .param("code", "c")
                        .param("state", packagedState("https://evil.example/")))
                .andExpect(status().is3xxRedirection())
                .andExpect(header().string("Location", "/login?error"));
    }

    private static String packagedState(String callback) {
        return RedirectStateCodec.encode(new StateWithRedirectURI("t", null, callback, "c".repeat(43), null));
    }

    @Test
    void githubProviderRedirectsToGithub() throws Exception {
        mockMvc.perform(get("/oauth2/authorization/github"))
                .andExpect(status().is3xxRedirection())
                .andExpect(header().string("Location", containsString("github.com/login/oauth/authorize")));
    }
}
