package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.ObjectInputStream;
import java.io.ObjectOutputStream;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;

/** The session store uses Java serialization; the user id and wrapped sign-in must survive it. */
class UserSessionAuthenticationTest {

    @Test
    void aBoundOAuth2SignInSurvivesSerialization() throws Exception {
        var authorities = List.of(new SimpleGrantedAuthority("OAUTH2_USER"));
        var google = new OAuth2AuthenticationToken(
                new DefaultOAuth2User(
                        authorities, Map.of("email", "user@example.com", "email_verified", true, "sub", "42"), "sub"),
                authorities,
                "google");

        UserSessionAuthentication restored = roundTrip(UserSessionAuthentication.of(7L, google));

        assertThat(restored.getUserId()).isEqualTo(7L);
        assertThat(restored.getName()).isEqualTo("42");
        assertThat(restored.isAuthenticated()).isTrue();
        assertThat(PrincipalEmail.of(restored)).contains("user@example.com");
        assertThat(SignedInUser.idOf(restored)).contains(7L);
    }

    @Test
    void aBoundEmailSignInSurvivesSerialization() throws Exception {
        var email = UsernamePasswordAuthenticationToken.authenticated(
                "user@example.com", null, List.of(new SimpleGrantedAuthority("ROLE_USER")));

        UserSessionAuthentication restored = roundTrip(UserSessionAuthentication.of(8L, email));

        assertThat(restored.getUserId()).isEqualTo(8L);
        assertThat(restored.getName()).isEqualTo("user@example.com");
    }

    @Test
    void aProviderIdentitySignInSurvivesSerializationWithNoAddress() throws Exception {
        UserSessionAuthentication restored = roundTrip(UserSessionAuthentication.ofProviderIdentity(9L));

        assertThat(restored.getUserId()).isEqualTo(9L);
        assertThat(restored.getName()).isEqualTo("user:9");
        assertThat(restored.isAuthenticated()).isTrue();
        assertThat(PrincipalEmail.of(restored)).isEmpty();
        assertThat(SignedInUser.isSignedIn(restored)).isTrue();
    }

    private static UserSessionAuthentication roundTrip(UserSessionAuthentication authentication) throws Exception {
        var bytes = new ByteArrayOutputStream();
        try (var out = new ObjectOutputStream(bytes)) {
            out.writeObject(authentication);
        }
        try (var in = new ObjectInputStream(new ByteArrayInputStream(bytes.toByteArray()))) {
            return (UserSessionAuthentication) in.readObject();
        }
    }
}
