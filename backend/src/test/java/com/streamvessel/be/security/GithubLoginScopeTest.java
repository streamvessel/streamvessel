package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.security.client.ClientCallbacks;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.config.oauth2.client.CommonOAuth2Provider;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;

/** The github login asks for user:email whatever its registration declares. */
class GithubLoginScopeTest {

    private final CustomOAuth2AuthorizationRequestResolver resolver = new CustomOAuth2AuthorizationRequestResolver(
            new InMemoryClientRegistrationRepository(
                    CommonOAuth2Provider.GITHUB
                            .getBuilder("github")
                            .clientId("id")
                            .clientSecret("secret")
                            .build(),
                    CommonOAuth2Provider.GOOGLE
                            .getBuilder("google")
                            .clientId("id")
                            .clientSecret("secret")
                            .build()),
            "/oauth2/authorization",
            new ClientCallbacks(""));

    private static MockHttpServletRequest start(String registration) {
        var request = new MockHttpServletRequest("GET", "/oauth2/authorization/" + registration);
        request.setServletPath("/oauth2/authorization/" + registration);
        return request;
    }

    @Test
    void githubAsksToReadTheUsersEmailAddresses() {
        assertThat(resolver.resolve(start("github")).getScopes()).containsExactlyInAnyOrder("read:user", "user:email");
    }

    @Test
    void otherProvidersKeepTheirOwnScopes() {
        assertThat(resolver.resolve(start("google")).getScopes())
                .containsExactlyInAnyOrder("openid", "profile", "email");
    }
}
