package com.streamvessel.be.mcp.oauth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationCode;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationException;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationToken;
import org.springframework.security.oauth2.server.authorization.context.AuthorizationServerContext;
import org.springframework.security.oauth2.server.authorization.context.AuthorizationServerContextHolder;
import org.springframework.security.oauth2.server.authorization.settings.AuthorizationServerSettings;
import org.springframework.security.oauth2.server.authorization.web.OAuth2AuthorizationEndpointFilter;

/**
 * IssuerIdentifiedResponses copies the framework's private response building, so each answer is
 * compared with the stock filter's: ours must be exactly the framework's plus {@code iss}. A
 * framework release that changes how it answers fails here instead of drifting from our copy.
 */
class IssuerIdentifiedResponsesTest {

    private static final String ISSUER = "https://app.example/be";
    private static final String CALLBACK = "https://client.example/cb?keep=1";
    private static final Authentication USER = new TestingAuthenticationToken("user", null, "ROLE_USER");

    @BeforeEach
    void setIssuer() {
        AuthorizationServerContextHolder.setContext(new AuthorizationServerContext() {
            @Override
            public String getIssuer() {
                return ISSUER;
            }

            @Override
            public AuthorizationServerSettings getAuthorizationServerSettings() {
                return AuthorizationServerSettings.builder().build();
            }
        });
    }

    @AfterEach
    void clearIssuer() {
        AuthorizationServerContextHolder.resetContext();
    }

    @Test
    void theCodeIsTheFrameworksAnswerPlusIss() throws Exception {
        OAuth2AuthorizationCodeRequestAuthenticationToken approved =
                new OAuth2AuthorizationCodeRequestAuthenticationToken(
                        "https://app.example/be/oauth/authorize",
                        "client",
                        USER,
                        new OAuth2AuthorizationCode("c0de-_9", null, null),
                        CALLBACK,
                        "st ate&+",
                        Set.of("mcp:read"));

        assertOursIsTheFrameworksPlusIss(authentication -> approved);
    }

    @Test
    void anErrorIsTheFrameworksAnswerPlusIss() throws Exception {
        OAuth2AuthorizationCodeRequestAuthenticationException refused = refusal(CALLBACK);

        assertOursIsTheFrameworksPlusIss(authentication -> {
            throw refused;
        });
    }

    @Test
    void anErrorWithoutAValidatedRedirectIsNotRedirected() throws Exception {
        OAuth2AuthorizationCodeRequestAuthenticationException refused = refusal(null);

        MockHttpServletResponse ours = run(
                authentication -> {
                    throw refused;
                },
                true);

        assertThat(ours.getStatus()).isEqualTo(400);
        assertThat(ours.getHeader(HttpHeaders.LOCATION)).isNull();
        assertThat(ours.getErrorMessage())
                .isEqualTo(run(
                                authentication -> {
                                    throw refused;
                                },
                                false)
                        .getErrorMessage());
    }

    /** Where the framework's handler would fail its cast and answer 500, ours answers 400. */
    @Test
    void anErrorOfAnotherKindIsAnErrorPage() throws Exception {
        MockHttpServletResponse ours = run(
                authentication -> {
                    throw new OAuth2AuthenticationException(new OAuth2Error("server_error"));
                },
                true);

        assertThat(ours.getStatus()).isEqualTo(400);
        assertThat(ours.getHeader(HttpHeaders.LOCATION)).isNull();
    }

    private static OAuth2AuthorizationCodeRequestAuthenticationException refusal(String redirectUri) {
        OAuth2AuthorizationCodeRequestAuthenticationToken asked = new OAuth2AuthorizationCodeRequestAuthenticationToken(
                "https://app.example/be/oauth/authorize",
                "client",
                USER,
                redirectUri,
                "st ate&+",
                Set.of("mcp:read"),
                Map.of());
        return new OAuth2AuthorizationCodeRequestAuthenticationException(
                new OAuth2Error("invalid_target", "not this one & that", "https://docs.example/e?x=1"), asked);
    }

    private static void assertOursIsTheFrameworksPlusIss(AuthenticationManager manager) throws Exception {
        String framework = run(manager, false).getHeader(HttpHeaders.LOCATION);
        String ours = run(manager, true).getHeader(HttpHeaders.LOCATION);

        assertThat(framework).isNotNull().doesNotContain("iss=");
        assertThat(ours).isEqualTo(framework + "&iss=https%3A%2F%2Fapp.example%2Fbe");
    }

    private static MockHttpServletResponse run(AuthenticationManager manager, boolean ours) throws Exception {
        OAuth2AuthorizationEndpointFilter filter = new OAuth2AuthorizationEndpointFilter(manager);
        if (ours) {
            filter.setAuthenticationSuccessHandler(IssuerIdentifiedResponses::code);
            filter.setAuthenticationFailureHandler(IssuerIdentifiedResponses::error);
        }
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/oauth2/authorize");
        request.setQueryString("response_type=code&client_id=client&scope=mcp:read&state=s"
                + "&code_challenge=abc&code_challenge_method=S256");
        request.setParameter("response_type", "code");
        request.setParameter("client_id", "client");
        request.setParameter("scope", "mcp:read");
        request.setParameter("state", "s");
        request.setParameter("code_challenge", "abc");
        request.setParameter("code_challenge_method", "S256");
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, new MockFilterChain());
        return response;
    }
}
