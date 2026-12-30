package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.owner.SignUpRule;
import com.streamvessel.be.provider.TestProviderProperties;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.PrincipalEmail;
import com.streamvessel.be.security.UserSessionAuthentication;
import com.streamvessel.be.security.client.ClientTokenAuthentication;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;

class AuthServiceUserResolutionTest {

    private final UserRepository userRepository = mock(UserRepository.class);
    private final UserService userService =
            new UserService(userRepository, TestProviderProperties.SHARED_INSTALL, mock(SignUpRule.class));
    private final AuthService authService = new AuthService(
            userService,
            mock(S3ConnectionService.class),
            mock(S3ClientProvider.class),
            mock(ConnectionShareService.class),
            mock(SignUpRule.class));

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void resolvesUserFromAnOAuth2Principal() {
        User user = userWithEmail("user@example.com");
        when(userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc("user@example.com"))
                .thenReturn(Optional.of(user));
        SecurityContextHolder.getContext()
                .setAuthentication(new OAuth2AuthenticationToken(
                        new DefaultOAuth2User(
                                List.of(),
                                Map.of("email", "user@example.com", "email_verified", true, "sub", "42"),
                                "sub"),
                        List.of(),
                        "google"));

        assertThat(authService.getUser()).isSameAs(user);
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(booleans = false)
    void rejectsAnOAuth2PrincipalWhoseEmailIsNotVerified(Boolean verified) {
        Map<String, Object> attributes = new HashMap<>(Map.of("email", "user@example.com", "sub", "42"));
        attributes.put("email_verified", verified);
        SecurityContextHolder.getContext()
                .setAuthentication(new OAuth2AuthenticationToken(
                        new DefaultOAuth2User(List.of(), attributes, "sub"), List.of(), "google"));

        assertThatThrownBy(authService::getUser).isInstanceOf(NotAuthorizedException.class);
        verify(userRepository, never()).findFirstByEmailIgnoreCaseOrderByIdAsc(any());
    }

    @Test
    void resolvesUserFromAnOtpPrincipalWhoseNameIsTheEmail() {
        User user = userWithEmail("user@example.com");
        when(userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc("user@example.com"))
                .thenReturn(Optional.of(user));
        SecurityContextHolder.getContext()
                .setAuthentication(UsernamePasswordAuthenticationToken.authenticated(
                        "user@example.com", null, List.of(new SimpleGrantedAuthority("ROLE_USER"))));

        assertThat(authService.getUser()).isSameAs(user);
    }

    @Test
    void rejectsAnAnonymousPrincipal() {
        SecurityContextHolder.getContext()
                .setAuthentication(UsernamePasswordAuthenticationToken.unauthenticated("anonymousUser", null));

        assertThatThrownBy(authService::getUser).isInstanceOf(NotAuthorizedException.class);
    }

    /**
     * The real anonymous token reports itself authenticated and names itself "anonymousUser", so
     * only the type check stops it from being looked up as if it were an email.
     */
    @Test
    void rejectsTheAnonymousTokenWithoutLookingItUp() {
        SecurityContextHolder.getContext()
                .setAuthentication(new AnonymousAuthenticationToken(
                        "key", "anonymousUser", List.of(new SimpleGrantedAuthority("ROLE_ANONYMOUS"))));

        assertThatThrownBy(authService::getUser).isInstanceOf(NotAuthorizedException.class);
        verify(userRepository, never()).findFirstByEmailIgnoreCaseOrderByIdAsc(any());
    }

    /**
     * A client token's principal is the user id, so resolving it the ordinary way looks up the
     * string "42" as an address and 401s every route the token reaches.
     */
    @Test
    void resolvesUserFromAClientTokenPrincipal() {
        User user = userWithEmail("user@example.com");
        when(userRepository.findById(42L)).thenReturn(Optional.of(user));
        SecurityContextHolder.getContext().setAuthentication(new ClientTokenAuthentication(42L, UUID.randomUUID()));

        assertThat(authService.getUser()).isSameAs(user);
        verify(userRepository, never()).findFirstByEmailIgnoreCaseOrderByIdAsc(any());
    }

    @Test
    void rejectsAClientTokenWhoseUserRowIsGone() {
        when(userRepository.findById(42L)).thenReturn(Optional.empty());
        SecurityContextHolder.getContext().setAuthentication(new ClientTokenAuthentication(42L, UUID.randomUUID()));

        assertThatThrownBy(authService::getUser).isInstanceOf(NotAuthorizedException.class);
    }

    /** The session reaches its own account (id 7), not the account holding its email. */
    @Test
    void resolvesASessionByTheUserIdItCarriesNotByItsAddress() {
        User own = userWithEmail("user@example.com");
        own.setId(7L);
        when(userRepository.findById(7L)).thenReturn(Optional.of(own));
        SecurityContextHolder.getContext()
                .setAuthentication(UserSessionAuthentication.of(7L, googleLogin("user@example.com")));

        assertThat(authService.getUser()).isSameAs(own);
        verify(userRepository, never()).findFirstByEmailIgnoreCaseOrderByIdAsc(any());
    }

    /** If the account is gone, the session is signed out; it never falls back to the email. */
    @Test
    void rejectsASessionWhoseUserRowIsGoneWithoutTryingItsAddress() {
        when(userRepository.findById(7L)).thenReturn(Optional.empty());
        SecurityContextHolder.getContext()
                .setAuthentication(UserSessionAuthentication.of(7L, googleLogin("user@example.com")));

        assertThatThrownBy(authService::getUser).isInstanceOf(NotAuthorizedException.class);
        verify(userRepository, never()).findFirstByEmailIgnoreCaseOrderByIdAsc(any());
    }

    /** An identity provider's sign-in has no email and reaches its account by id. */
    @Test
    void resolvesAProviderSignInWithNoAddressByItsUserId() {
        User own = new User();
        own.setId(9L);
        when(userRepository.findById(9L)).thenReturn(Optional.of(own));
        UserSessionAuthentication session = UserSessionAuthentication.ofProviderIdentity(9L);
        SecurityContextHolder.getContext().setAuthentication(session);

        assertThat(authService.getUser()).isSameAs(own);
        assertThat(PrincipalEmail.of(session)).isEmpty();
        assertThat(session.getName()).isEqualTo("user:9");
    }

    /** An MCP token is refused without any lookup; WebhookCallers loads its user. */
    @Test
    void refusesAnMcpTokenWithoutLookingItUp() {
        SecurityContextHolder.getContext()
                .setAuthentication(new McpTokenAuthentication(
                        42L,
                        McpScope.FULL.filePermissions(),
                        UUID.randomUUID(),
                        TokenScopes.UNRESTRICTED,
                        false,
                        McpTokenKind.PERSONAL,
                        McpAutomationPermission.MANAGE,
                        null));

        assertThatThrownBy(authService::getUser).isInstanceOf(NotAuthorizedException.class);
        verify(userRepository, never()).findById(any());
        verify(userRepository, never()).findFirstByEmailIgnoreCaseOrderByIdAsc(any());
    }

    /** Name, principal and email read as the wrapped Google sign-in. */
    @Test
    void aBoundSessionReadsAsTheSignInItWraps() {
        OAuth2AuthenticationToken google = googleLogin("user@example.com");

        UserSessionAuthentication session = UserSessionAuthentication.of(7L, google);

        assertThat(session.getName()).isEqualTo(google.getName());
        assertThat(session.getPrincipal()).isSameAs(google.getPrincipal());
        assertThat(session.getAuthorities()).isEqualTo(google.getAuthorities());
        assertThat(PrincipalEmail.of(session)).contains("user@example.com");
    }

    private static OAuth2AuthenticationToken googleLogin(String email) {
        return new OAuth2AuthenticationToken(
                new DefaultOAuth2User(List.of(), Map.of("email", email, "email_verified", true, "sub", "42"), "sub"),
                List.of(),
                "google");
    }

    private User userWithEmail(String email) {
        User user = new User();
        user.setEmail(email);
        return user;
    }
}
