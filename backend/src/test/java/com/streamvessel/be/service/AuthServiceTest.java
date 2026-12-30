package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.owner.SignUpClosedException;
import com.streamvessel.be.owner.SignUpRule;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.web.server.ResponseStatusException;

@ExtendWith(MockitoExtension.class)
class AuthServiceTest {

    private static final String EMAIL = "githubuser@test.com";

    @Mock
    private UserService userService;

    @Mock
    private S3ConnectionService s3ConnectionService;

    @Mock
    private S3ClientProvider s3ClientProvider;

    @Mock
    private ConnectionShareService connectionShareService;

    @Mock
    private SignUpRule signUpRule;

    @InjectMocks
    private AuthService authService;

    @Test
    void githubLogin_newUser_registersWithNameSplitIntoFirstAndLast() {
        when(userService.getUserByEmail(EMAIL)).thenReturn(null);

        authService.processOAuth2Login(githubToken(Map.of("name", "Grace Brewster Hopper")));

        verify(userService).createNewUser(EMAIL, "Grace", "Brewster Hopper");
    }

    @Test
    void aClosedServerRegistersNoStranger() {
        when(userService.getUserByEmail(EMAIL)).thenReturn(null);
        doThrow(new SignUpClosedException()).when(signUpRule).requireAllowed(EMAIL);

        assertThatThrownBy(() -> authService.processOAuth2Login(githubToken(Map.of("name", "Grace"))))
                .isInstanceOf(SignUpClosedException.class);
        verify(userService, never()).createNewUser(any(), any(), any());
    }

    @Test
    void githubLogin_singleWordName_hasNoLastName() {
        when(userService.getUserByEmail(EMAIL)).thenReturn(null);

        authService.processOAuth2Login(githubToken(Map.of("name", "Madonna")));

        verify(userService).createNewUser(EMAIL, "Madonna", null);
    }

    @Test
    void githubLogin_withoutName_fallsBackToLoginHandle() {
        when(userService.getUserByEmail(EMAIL)).thenReturn(null);

        authService.processOAuth2Login(githubToken(Map.of("login", "octocat")));

        verify(userService).createNewUser(EMAIL, "octocat", null);
    }

    @Test
    void githubLogin_existingUser_isNotRegisteredAgain() {
        when(userService.getUserByEmail(EMAIL)).thenReturn(new User());

        authService.processOAuth2Login(githubToken(Map.of("name", "Grace Hopper")));

        verify(userService, never()).createNewUser(any(), any(), any());
    }

    @Test
    void oauthLogin_withUnverifiedEmail_isRefused_andNeitherFindsNorRegistersAnAccount() {
        Map<String, Object> attributes = Map.of("email", EMAIL, "email_verified", false);
        var authorities = List.of(new SimpleGrantedAuthority("OAUTH2_USER"));
        var token = new OAuth2AuthenticationToken(
                new DefaultOAuth2User(authorities, attributes, "email"), authorities, "google");

        assertThatThrownBy(() -> authService.processOAuth2Login(token)).isInstanceOf(NotAuthorizedException.class);
        verifyNoInteractions(userService);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = " ")
    void blankBucketIsABadRequestBeforeAnyLookup(String bucket) {
        assertThatThrownBy(() -> authService.getS3Client(UUID.randomUUID(), bucket))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode().value()).isEqualTo(400));
        verifyNoInteractions(connectionShareService, s3ClientProvider);
    }

    private static OAuth2AuthenticationToken githubToken(Map<String, Object> extraAttributes) {
        Map<String, Object> attributes = new HashMap<>(extraAttributes);
        attributes.put("email", EMAIL);
        attributes.put("email_verified", true);
        var authorities = List.of(new SimpleGrantedAuthority("OAUTH2_USER"));
        var principal = new DefaultOAuth2User(authorities, attributes, "email");
        return new OAuth2AuthenticationToken(principal, authorities, "github");
    }
}
