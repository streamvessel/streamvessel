package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserRequest;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserService;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.oauth2.core.user.OAuth2User;

class VerifiedEmailUserServiceTest {

    @SuppressWarnings("unchecked")
    private final OAuth2UserService<OAuth2UserRequest, OAuth2User> delegate = mock(OAuth2UserService.class);

    private final OAuth2UserRequest request = mock(OAuth2UserRequest.class);
    private final VerifiedEmailUserService<OAuth2UserRequest, OAuth2User> service =
            new VerifiedEmailUserService<>(delegate);

    @Test
    void verifiedEmail_passesThrough() {
        OAuth2User user = user("user@example.com", true);
        when(delegate.loadUser(request)).thenReturn(user);

        assertThat(service.loadUser(request)).isSameAs(user);
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(booleans = false)
    void unverifiedEmail_failsAuthentication(Boolean verified) {
        when(delegate.loadUser(request)).thenReturn(user("victim@example.com", verified));

        assertThatThrownBy(() -> service.loadUser(request))
                .isInstanceOfSatisfying(
                        OAuth2AuthenticationException.class,
                        e -> assertThat(e.getError().getErrorCode()).isEqualTo("email_unverified"));
    }

    @Test
    void missingEmail_failsAuthentication() {
        when(delegate.loadUser(request)).thenReturn(user(null, true));

        assertThatThrownBy(() -> service.loadUser(request)).isInstanceOf(OAuth2AuthenticationException.class);
    }

    private static OAuth2User user(String email, Boolean verified) {
        Map<String, Object> attributes = new HashMap<>(Map.of("sub", "subject"));
        if (email != null) {
            attributes.put("email", email);
        }
        if (verified != null) {
            attributes.put("email_verified", verified);
        }
        return new DefaultOAuth2User(List.of(), attributes, "sub");
    }
}
