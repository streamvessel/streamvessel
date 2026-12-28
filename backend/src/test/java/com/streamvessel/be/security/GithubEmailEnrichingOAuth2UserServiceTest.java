package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserRequest;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserService;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestOperations;

class GithubEmailEnrichingOAuth2UserServiceTest {

    private static final String EMAILS_URI = "https://api.github.com/user/emails?per_page=100";

    @SuppressWarnings("unchecked")
    private final OAuth2UserService<OAuth2UserRequest, OAuth2User> delegate = mock(OAuth2UserService.class);

    private final RestOperations restOperations = mock(RestOperations.class);
    private final GithubEmailEnrichingOAuth2UserService service =
            new GithubEmailEnrichingOAuth2UserService(delegate, restOperations);

    @Test
    void hiddenEmail_isBackfilledFromEmailsEndpoint_preferringPrimaryVerified() {
        OAuth2UserRequest request = githubRequest();
        when(delegate.loadUser(request)).thenReturn(githubUser(null));
        stubEmails(List.of(
                Map.of("email", "secondary@example.com", "primary", false, "verified", true),
                Map.of("email", "primary@example.com", "primary", true, "verified", true)));

        OAuth2User user = service.loadUser(request);

        assertThat(user.<String>getAttribute("email")).isEqualTo("primary@example.com");
        assertThat(user.<Boolean>getAttribute("email_verified")).isTrue();
        // The rest of the /user attributes must survive the enrichment.
        assertThat(user.<String>getAttribute("login")).isEqualTo("octocat");
        assertThat(user.getName()).isEqualTo("12345");
    }

    @Test
    void emailsEndpoint_isCalledWithTheAccessToken() {
        OAuth2UserRequest request = githubRequest();
        when(delegate.loadUser(request)).thenReturn(githubUser(null));
        ArgumentCaptor<HttpEntity<Void>> entity = ArgumentCaptor.captor();
        when(restOperations.exchange(
                        eq(EMAILS_URI), eq(HttpMethod.GET), entity.capture(), any(ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(
                        List.of(Map.of("email", "primary@example.com", "primary", true, "verified", true))));

        service.loadUser(request);

        assertThat(entity.getValue().getHeaders().getFirst(HttpHeaders.AUTHORIZATION))
                .isEqualTo("Bearer token-value");
    }

    @Test
    void unverifiedPrimary_fallsBackToAnyVerifiedAddress() {
        OAuth2UserRequest request = githubRequest();
        when(delegate.loadUser(request)).thenReturn(githubUser(null));
        stubEmails(List.of(
                Map.of("email", "unverified-primary@example.com", "primary", true, "verified", false),
                Map.of("email", "verified@example.com", "primary", false, "verified", true)));

        OAuth2User user = service.loadUser(request);

        assertThat(user.<String>getAttribute("email")).isEqualTo("verified@example.com");
    }

    @Test
    void noVerifiedEmail_isMarkedUnverified() {
        OAuth2UserRequest request = githubRequest();
        when(delegate.loadUser(request)).thenReturn(githubUser(null));
        stubEmails(List.of(Map.of("email", "unverified@example.com", "primary", true, "verified", false)));

        assertThat(service.loadUser(request).<Boolean>getAttribute("email_verified"))
                .isFalse();
    }

    @Test
    void emailsEndpointFailure_failsAuthentication_insteadOfLeakingARestException() {
        OAuth2UserRequest request = githubRequest();
        when(delegate.loadUser(request)).thenReturn(githubUser(null));
        when(restOperations.exchange(eq(EMAILS_URI), eq(HttpMethod.GET), any(), any(ParameterizedTypeReference.class)))
                .thenThrow(new ResourceAccessException("boom"));

        assertThatThrownBy(() -> service.loadUser(request)).isInstanceOf(OAuth2AuthenticationException.class);
    }

    @Test
    void verifiedPublicEmail_isKept_andMarkedVerified() {
        OAuth2UserRequest request = githubRequest();
        when(delegate.loadUser(request)).thenReturn(githubUser("public@example.com"));
        stubEmails(List.of(
                Map.of("email", "primary@example.com", "primary", true, "verified", true),
                Map.of("email", "public@example.com", "primary", false, "verified", true)));

        OAuth2User user = service.loadUser(request);

        assertThat(user.<String>getAttribute("email")).isEqualTo("public@example.com");
        assertThat(user.<Boolean>getAttribute("email_verified")).isTrue();
    }

    @Test
    void unverifiedPublicEmail_isMarkedUnverified_ratherThanSwitchedToAnotherAddress() {
        OAuth2UserRequest request = githubRequest();
        when(delegate.loadUser(request)).thenReturn(githubUser("victim@example.com"));
        stubEmails(List.of(
                Map.of("email", "victim@example.com", "primary", false, "verified", false),
                Map.of("email", "primary@example.com", "primary", true, "verified", true)));

        OAuth2User user = service.loadUser(request);

        assertThat(user.<String>getAttribute("email")).isEqualTo("victim@example.com");
        assertThat(user.<Boolean>getAttribute("email_verified")).isFalse();
    }

    @Test
    void otherRegistrations_passThroughUntouched() {
        OAuth2UserRequest request = new OAuth2UserRequest(
                registration("google").userNameAttributeName("sub").build(), accessToken());
        OAuth2User original =
                new DefaultOAuth2User(List.of(new SimpleGrantedAuthority("OAUTH2_USER")), Map.of("sub", "s"), "sub");
        when(delegate.loadUser(request)).thenReturn(original);

        assertThat(service.loadUser(request)).isSameAs(original);
        verifyNoInteractions(restOperations);
    }

    private void stubEmails(List<Map<String, Object>> emails) {
        when(restOperations.exchange(eq(EMAILS_URI), eq(HttpMethod.GET), any(), any(ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(emails));
    }

    private static OAuth2UserRequest githubRequest() {
        return new OAuth2UserRequest(
                registration("github").userNameAttributeName("id").build(), accessToken());
    }

    /** GitHub's /user always contains the email key — null when the user hides the address. */
    private static OAuth2User githubUser(String email) {
        Map<String, Object> attributes = new HashMap<>();
        attributes.put("id", "12345");
        attributes.put("login", "octocat");
        attributes.put("email", email);
        return new DefaultOAuth2User(List.of(new SimpleGrantedAuthority("OAUTH2_USER")), attributes, "id");
    }

    private static ClientRegistration.Builder registration(String registrationId) {
        return ClientRegistration.withRegistrationId(registrationId)
                .clientId("client")
                .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
                .redirectUri("{baseUrl}/login/oauth2/code/" + registrationId)
                .authorizationUri("https://example.com/authorize")
                .tokenUri("https://example.com/token")
                .userInfoUri("https://api.github.com/user");
    }

    private static OAuth2AccessToken accessToken() {
        return new OAuth2AccessToken(
                OAuth2AccessToken.TokenType.BEARER,
                "token-value",
                Instant.now(),
                Instant.now().plusSeconds(3600));
    }
}
