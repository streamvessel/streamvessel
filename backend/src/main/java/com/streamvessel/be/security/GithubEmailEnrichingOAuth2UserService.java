package com.streamvessel.be.security;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.security.oauth2.client.userinfo.DefaultOAuth2UserService;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserRequest;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserService;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.oidc.StandardClaimNames;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestOperations;

/**
 * For the github registration, sets {@code email} and {@code email_verified} from GET /user/emails,
 * since /user hides the address on request and never says whether it is verified.
 */
public class GithubEmailEnrichingOAuth2UserService implements OAuth2UserService<OAuth2UserRequest, OAuth2User> {

    static final String GITHUB_REGISTRATION_ID = "github";

    /**
     * What the github login must ask for: {@code user:email} is what lets /user/emails answer. Added
     * by {@code CustomOAuth2AuthorizationRequestResolver}, not the properties; see
     * {@code docs/configuration.md}, Dedicated install.
     */
    static final Set<String> REQUIRED_SCOPES = Set.of("read:user", "user:email");

    private final OAuth2UserService<OAuth2UserRequest, OAuth2User> delegate;
    private final RestOperations restOperations;

    public GithubEmailEnrichingOAuth2UserService(RestOperations restOperations) {
        this(new DefaultOAuth2UserService(), restOperations);
    }

    GithubEmailEnrichingOAuth2UserService(
            OAuth2UserService<OAuth2UserRequest, OAuth2User> delegate, RestOperations restOperations) {
        this.delegate = delegate;
        this.restOperations = restOperations;
    }

    @Override
    public OAuth2User loadUser(OAuth2UserRequest userRequest) throws OAuth2AuthenticationException {
        OAuth2User user = delegate.loadUser(userRequest);
        if (!GITHUB_REGISTRATION_ID.equals(userRequest.getClientRegistration().getRegistrationId())) {
            return user;
        }

        String publicEmail = user.getAttribute(StandardClaimNames.EMAIL);
        Optional<String> verified = verifiedEmail(userRequest, publicEmail);
        Map<String, Object> attributes = new HashMap<>(user.getAttributes());
        attributes.put(StandardClaimNames.EMAIL, verified.orElse(publicEmail));
        attributes.put(StandardClaimNames.EMAIL_VERIFIED, verified.isPresent());
        String nameAttribute = userRequest
                .getClientRegistration()
                .getProviderDetails()
                .getUserInfoEndpoint()
                .getUserNameAttributeName();
        return new DefaultOAuth2User(user.getAuthorities(), attributes, nameAttribute);
    }

    private Optional<String> verifiedEmail(OAuth2UserRequest userRequest, String publicEmail) {
        // Derived from the configured user-info-uri so tests can point it at a stub server.
        String emailsUri = userRequest
                        .getClientRegistration()
                        .getProviderDetails()
                        .getUserInfoEndpoint()
                        .getUri() + "/emails?per_page=100";
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(userRequest.getAccessToken().getTokenValue());

        List<Map<String, Object>> emails;
        try {
            emails = restOperations
                    .exchange(
                            emailsUri,
                            HttpMethod.GET,
                            new HttpEntity<>(headers),
                            new ParameterizedTypeReference<List<Map<String, Object>>>() {})
                    .getBody();
        } catch (RestClientException e) {
            String message = "Failed to fetch the email addresses of the GitHub account";
            throw new OAuth2AuthenticationException(
                    new OAuth2Error("github_email_unavailable", message, null), message, e);
        }

        List<Map<String, Object>> verified = (emails == null ? List.<Map<String, Object>>of() : emails)
                .stream()
                        .filter(email -> Boolean.TRUE.equals(email.get("verified")))
                        .toList();
        if (publicEmail != null) {
            return verified.stream()
                    .map(email -> (String) email.get(StandardClaimNames.EMAIL))
                    .filter(publicEmail::equalsIgnoreCase)
                    .findFirst();
        }
        return verified.stream()
                .filter(email -> Boolean.TRUE.equals(email.get("primary")))
                .findFirst()
                .or(() -> verified.stream().findFirst())
                .map(email -> (String) email.get(StandardClaimNames.EMAIL));
    }
}
