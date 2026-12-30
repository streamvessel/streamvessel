package com.streamvessel.be.security;

import com.streamvessel.be.security.client.ClientCallbacks;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import java.util.LinkedHashSet;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.DefaultOAuth2AuthorizationRequestResolver;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizationRequestResolver;
import org.springframework.security.oauth2.core.endpoint.OAuth2AuthorizationRequest;
import org.springframework.security.oauth2.core.endpoint.OAuth2ParameterNames;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;

@Slf4j
public class CustomOAuth2AuthorizationRequestResolver implements OAuth2AuthorizationRequestResolver {

    static final String CLIENT_CALLBACK_PARAMETER = "client_callback";
    static final String CODE_CHALLENGE_PARAMETER = "code_challenge";

    /**
     * An S256 challenge is base64url of a 32-byte hash, so it is exactly 43 unpadded characters.
     * The wider {@code [A-Za-z0-9._~-]{43,128}} is RFC 7636's {@code verifier} production, and
     * accepting it here would admit challenges no S256 derivation can produce — codes minted
     * against them could never be redeemed.
     */
    private static final Pattern S256_CHALLENGE = Pattern.compile("[A-Za-z0-9_-]{43}");

    private final OAuth2AuthorizationRequestResolver defaultResolver;
    private final ClientRegistrationRepository clientRegistrationRepository;
    private final RequestMatcher authorizationRequestMatcher;
    private final ClientCallbacks clientCallbacks;

    public CustomOAuth2AuthorizationRequestResolver(
            ClientRegistrationRepository repo, String authorizationRequestBaseUri, ClientCallbacks clientCallbacks) {
        this.defaultResolver = new DefaultOAuth2AuthorizationRequestResolver(repo, authorizationRequestBaseUri);
        this.clientRegistrationRepository = repo;
        this.clientCallbacks = clientCallbacks;
        // Deliberately mirrors the matcher DefaultOAuth2AuthorizationRequestResolver builds
        // internally; keep in sync if Spring Security changes how it derives that pattern.
        this.authorizationRequestMatcher =
                PathPatternRequestMatcher.withDefaults().matcher(authorizationRequestBaseUri + "/{registrationId}");
    }

    @Override
    public OAuth2AuthorizationRequest resolve(HttpServletRequest request) {
        // A provider id we have no registration for is client input, not a server fault: treat it
        // as no match so the request falls through to a 404 instead of the default resolver's 500.
        RequestMatcher.MatchResult match = authorizationRequestMatcher.matcher(request);
        if (match.isMatch()
                && clientRegistrationRepository.findByRegistrationId(
                                match.getVariables().get("registrationId"))
                        == null) {
            log.warn("OAuth2 login attempted for unknown provider: {}", SafeRedirect.forLog(request.getRequestURI()));
            return null;
        }
        OAuth2AuthorizationRequest authRequest = defaultResolver.resolve(request);
        return customize(authRequest, request);
    }

    @Override
    public OAuth2AuthorizationRequest resolve(HttpServletRequest request, String clientRegistrationId) {
        // Intentionally unguarded: the id here is server-derived, not attacker-controlled
        // path input, so an unknown id is a programming error that should fail loudly.
        OAuth2AuthorizationRequest authRequest = defaultResolver.resolve(request, clientRegistrationId);
        return customize(authRequest, request);
    }

    private OAuth2AuthorizationRequest customize(OAuth2AuthorizationRequest found, HttpServletRequest request) {
        if (found == null) return null;
        OAuth2AuthorizationRequest authRequest = withRequiredScopes(found);

        String clientCallback = request.getParameter(CLIENT_CALLBACK_PARAMETER);
        if (clientCallback != null && !clientCallback.isBlank()) {
            // Ahead of the redirect_uri handling below, which returns early when that parameter is
            // absent — and a packaged client sends no redirect_uri.
            return customizeForPackagedClient(authRequest, request, clientCallback);
        }

        String redirectUrl =
                request.getParameter("redirect_uri"); // e.g., from frontend: /login?redirect_uri=/dashboard

        if (redirectUrl == null || redirectUrl.isBlank()) {
            return authRequest;
        }
        if (!SafeRedirect.isSafe(redirectUrl)) {
            // Keep an off-site target out of the state entirely; the login itself still proceeds.
            log.warn("Ignoring unsafe redirect_uri '{}'", SafeRedirect.forLog(redirectUrl));
            return authRequest;
        }

        var state = new StateWithRedirectURI(authRequest.getState(), redirectUrl);
        return OAuth2AuthorizationRequest.from(authRequest)
                .state(RedirectStateCodec.encode(state))
                .build();
    }

    /** Adds the scopes the github login needs to whatever its registration asks for. */
    private static OAuth2AuthorizationRequest withRequiredScopes(OAuth2AuthorizationRequest authRequest) {
        Object registrationId = authRequest.getAttribute(OAuth2ParameterNames.REGISTRATION_ID);
        if (!GithubEmailEnrichingOAuth2UserService.GITHUB_REGISTRATION_ID.equals(registrationId)
                || authRequest.getScopes().containsAll(GithubEmailEnrichingOAuth2UserService.REQUIRED_SCOPES)) {
            return authRequest;
        }
        var scopes = new LinkedHashSet<>(authRequest.getScopes());
        scopes.addAll(GithubEmailEnrichingOAuth2UserService.REQUIRED_SCOPES);
        return OAuth2AuthorizationRequest.from(authRequest).scopes(scopes).build();
    }

    /**
     * Both refusals answer null, which the authorization endpoint turns into a 404 — the login must
     * not start at all. Ignoring the bad parameter and carrying on, as the redirect_uri branch does,
     * would complete a sign-in whose result had nowhere safe to go.
     */
    private OAuth2AuthorizationRequest customizeForPackagedClient(
            OAuth2AuthorizationRequest authRequest, HttpServletRequest request, String clientCallback) {
        if (clientCallbacks.resolve(clientCallback).isEmpty()) {
            log.warn(
                    "Refusing packaged-client login for unallowlisted callback '{}'",
                    SafeRedirect.forLog(clientCallback));
            return null;
        }

        String codeChallenge = request.getParameter(CODE_CHALLENGE_PARAMETER);
        // Mandatory, not optional. Every install of a published extension shares one callback URL,
        // and any program on the computer can listen where the desktop app does, so
        // the challenge is the only thing binding the resulting code to the browser that asked for
        // it; a flow allowed to start without one yields a code redeemable by anyone holding it.
        if (codeChallenge == null || !S256_CHALLENGE.matcher(codeChallenge).matches()) {
            log.warn("Refusing packaged-client login with no usable S256 code challenge");
            return null;
        }

        var state = new StateWithRedirectURI(
                authRequest.getState(), null, clientCallback, codeChallenge, priorPrincipal(request.getSession(false)));
        return OAuth2AuthorizationRequest.from(authRequest)
                .state(RedirectStateCodec.encode(state))
                .build();
    }

    /**
     * Who this browser was already signed in as, so the success handler can tell the web app's own
     * session from somebody else's, which the callback would otherwise silently take over.
     */
    private static String priorPrincipal(HttpSession session) {
        if (session == null) {
            return null;
        }
        Object context = session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY);
        if (!(context instanceof SecurityContext securityContext)) {
            return null;
        }
        return PrincipalFingerprint.of(securityContext.getAuthentication());
    }
}
