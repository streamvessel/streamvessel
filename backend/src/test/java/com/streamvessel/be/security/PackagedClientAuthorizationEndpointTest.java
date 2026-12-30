package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * The authorization leg of packaged-client sign-in. Every refusal here is a 404, because the
 * resolver answers null and the authorization endpoint has nothing left to dispatch — the login
 * must not start rather than start and end up with nowhere safe to send the result.
 */
@SpringBootTest
@DisabledInAotMode
class PackagedClientAuthorizationEndpointTest {

    /** Matches app.chrome-extension.ids in src/test/resources/application.properties. */
    private static final String CALLBACK = "https://unit-test-extension.chromiumapp.org/";

    private static final String CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    @Autowired
    private WebApplicationContext context;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(springSecurity())
                .build();
    }

    private MvcResult authorize(String callback, String challenge) throws Exception {
        var request = get("/oauth2/authorization/google");
        if (callback != null) {
            request = request.param("client_callback", callback);
        }
        if (challenge != null) {
            request = request.param("code_challenge", challenge);
        }
        return mockMvc.perform(request).andReturn();
    }

    private static Optional<StateWithRedirectURI> stateFrom(MvcResult result) {
        String location = result.getResponse().getHeader("Location");
        assertThat(location).as("Location header").isNotNull();
        String state = UriComponentsBuilder.fromUriString(location)
                .build()
                .getQueryParams()
                .getFirst("state");
        assertThat(state).as("state parameter").isNotNull();
        return RedirectStateCodec.decode(state);
    }

    @Test
    void anAllowlistedCallbackWithAChallengeStartsTheFlowAndCarriesBothInTheState() throws Exception {
        MvcResult result = authorize(CALLBACK, CHALLENGE);

        assertThat(result.getResponse().getStatus()).isEqualTo(302);
        assertThat(stateFrom(result)).get().satisfies(state -> {
            assertThat(state.clientCallback()).isEqualTo(CALLBACK);
            assertThat(state.codeChallenge()).isEqualTo(CHALLENGE);
        });
    }

    @Test
    void theDesktopAppsListenerStartsTheFlowToo() throws Exception {
        String listener = "http://127.0.0.1:49152/callback";

        MvcResult result = authorize(listener, CHALLENGE);

        assertThat(result.getResponse().getStatus()).isEqualTo(302);
        assertThat(stateFrom(result))
                .get()
                .satisfies(state -> assertThat(state.clientCallback()).isEqualTo(listener));
    }

    @Test
    void anUnallowlistedCallbackIsRefused() throws Exception {
        mockMvc.perform(get("/oauth2/authorization/google")
                        .param("client_callback", "https://unit-test-extension.chromiumapp.org.evil.com/")
                        .param("code_challenge", CHALLENGE))
                .andExpect(status().isNotFound());
    }

    /**
     * PKCE is what binds the resulting code to the browser that asked for it — every install of a
     * published build shares the one callback URL — so a flow may not start without a usable
     * challenge.
     */
    @ParameterizedTest(name = "refuses challenge: \"{0}\"")
    @ValueSource(
            strings = {
                "",
                "too-short",
                "has spaces in it aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "contains/slash+and+plus/aaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                // An S256 challenge is base64url of a 32-byte hash: exactly 43 chars, and '.' and '~'
                // belong to the verifier alphabet rather than this one. Both of these are the right
                // length or the right alphabet but not both.
                "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw.cM",
                "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw~cM",
                "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cMx",
            })
    void aCallbackWithoutAUsableChallengeIsRefused(String challenge) throws Exception {
        mockMvc.perform(get("/oauth2/authorization/google")
                        .param("client_callback", CALLBACK)
                        .param("code_challenge", challenge))
                .andExpect(status().isNotFound());
    }

    @Test
    void aCallbackWithNoChallengeAtAllIsRefused() throws Exception {
        assertThat(authorize(CALLBACK, null).getResponse().getStatus()).isEqualTo(404);
    }

    /** The web login is untouched by any of the above: no client_callback, no new behaviour. */
    @Test
    void anOrdinaryWebLoginCarriesNoPackagedClientState() throws Exception {
        MvcResult result = authorize(null, null);

        assertThat(result.getResponse().getStatus()).isEqualTo(302);
        // Spring's own random state, which is not ours and does not decode.
        assertThat(stateFrom(result)).isEmpty();
    }

    /**
     * Starting a flow must not shorten the browser's session. Spring's session-fixation strategy is
     * changeSessionId, which keeps the same session object through a later login, so a shortened
     * interval set here would survive onto an authenticated web session and expire it early.
     */
    @Test
    void startingAFlowLeavesTheSessionLifetimeAlone() throws Exception {
        MockHttpSession existing = new MockHttpSession();
        existing.setMaxInactiveInterval(1_209_600);

        mockMvc.perform(get("/oauth2/authorization/google")
                .session(existing)
                .param("client_callback", CALLBACK)
                .param("code_challenge", CHALLENGE));

        assertThat(existing.getMaxInactiveInterval()).isEqualTo(1_209_600);
    }
}
