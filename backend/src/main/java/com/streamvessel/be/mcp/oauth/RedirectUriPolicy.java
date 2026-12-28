package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.security.SafeRedirect;
import com.streamvessel.be.security.SignedInUser;
import java.net.URI;
import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2ErrorCodes;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationContext;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationException;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationToken;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationValidator;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2ClientRegistrationAuthenticationContext;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2ClientRegistrationAuthenticationToken;
import org.springframework.util.StringUtils;
import org.springframework.web.util.UriComponents;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * One redirect rule, applied at registration, at authorization and on every answer.
 *
 * At registration (open DCR) a redirect URI must be on the allowlist, {@code http} on a loopback
 * host, or any other {@code https} URI. At authorization it must match a registered one exactly,
 * except that a loopback URI matches on any port. The framework's own authorization check treats only
 * IP literals as loopback, so Claude Code's {@code http://localhost:<ephemeral>/callback} fails it.
 *
 * A URI that is neither on the allowlist nor loopback is trusted per user: the authorize endpoint
 * sends a code or an error there only for a signed-in user who added it on the MCP page
 * ({@link TrustedRedirectUris}). See docs/design-notes/mcp-oauth.md, Trusted redirect URIs.
 */
@Slf4j
final class RedirectUriPolicy {

    static final int MAX_REDIRECT_URIS = 5;
    /** Longer than any real callback, and inside a btree entry for the trusted URIs' unique index. */
    static final int MAX_TRUSTED_URI_LENGTH = 2000;
    /** Hosts a redirect may name to reach the user's own machine, on any port. */
    private static final Set<String> LOOPBACK_HOSTS = Set.of("127.0.0.1", "[::1]", "localhost");
    /**
     * Allowlisted redirectors that forward a code only to this computer: VS Code's, which pass it on
     * to a vscode:// URI or a loopback address named by the request's own state. A code sent there
     * is as open to any local program as a loopback one, so the consent screen warns alike.
     */
    private static final Set<String> LOCAL_FORWARDERS = Set.of(
            "https://vscode.dev/redirect",
            "https://insiders.vscode.dev/redirect",
            "https://mcp.docker.com/oauth/callback");

    /** The error the authorize endpoint answers with when a signed-in user does not trust the URI. */
    static final String UNTRUSTED_REDIRECT_URI = "untrusted_redirect_uri";

    private final List<String> allowlist;
    private final TrustedRedirectUris trusted;

    RedirectUriPolicy(List<String> allowlist, TrustedRedirectUris trusted) {
        this.allowlist = List.copyOf(allowlist);
        this.trusted = trusted;
    }

    static boolean isLoopback(String host) {
        return LOOPBACK_HOSTS.contains(host);
    }

    /** Whether a code sent to this redirect URI ends on the user's own machine. */
    static boolean endsOnThisComputer(String uri) {
        return LOCAL_FORWARDERS.contains(uri) || loopback(uri) != null;
    }

    /** The whole registration validator: the default chain's scope check is left out on purpose. */
    Consumer<OAuth2ClientRegistrationAuthenticationContext> registrationValidator() {
        return context -> {
            List<String> uris = ((OAuth2ClientRegistrationAuthenticationToken) context.getAuthentication())
                    .getClientRegistration()
                    .getRedirectUris();
            if (uris == null
                    || uris.isEmpty()
                    || uris.size() > MAX_REDIRECT_URIS
                    || !uris.stream().allMatch(this::registrable)) {
                log.info(
                        "MCP client registration refused for redirect URIs {}",
                        uris == null
                                ? List.of()
                                : uris.stream()
                                        .limit(MAX_REDIRECT_URIS + 1)
                                        .map(SafeRedirect::forLog)
                                        .toList());
                throw new OAuth2AuthenticationException(new OAuth2Error("invalid_redirect_uri"));
            }
        };
    }

    /**
     * Replaces the authorization request's redirect check and keeps the default scope check.
     *
     * The framework runs this twice for a signed-out user: once before sign-in, with an anonymous
     * principal, and again when they come back. A URI only a user can trust passes the first, so the
     * user reaches sign-in; nothing is sent there meanwhile, because {@link #mayAnswer} guards every
     * answer. Signed in, it must be one the user trusts.
     */
    Consumer<OAuth2AuthorizationCodeRequestAuthenticationContext> authorizationValidator() {
        Consumer<OAuth2AuthorizationCodeRequestAuthenticationContext> redirect = context -> {
            OAuth2AuthorizationCodeRequestAuthenticationToken asked = context.getAuthentication();
            String requested = asked.getRedirectUri();
            if (requested == null
                    || !matchesRegistered(
                            requested, context.getRegisteredClient().getRedirectUris())) {
                // No authentication on the exception: an unvalidated redirect is answered with an
                // error page, never sent back to the URI that just failed (RFC 6749 4.1.2.1).
                throw new OAuth2AuthorizationCodeRequestAuthenticationException(
                        new OAuth2Error(OAuth2ErrorCodes.INVALID_REQUEST, "redirect_uri", null), null);
            }
            Authentication principal = (Authentication) asked.getPrincipal();
            if (SignedInUser.isSignedIn(principal) && !mayAnswer(requested, principal)) {
                throw untrusted(requested);
            }
        };
        return redirect.andThen(OAuth2AuthorizationCodeRequestAuthenticationValidator.DEFAULT_SCOPE_VALIDATOR);
    }

    /**
     * Whether an answer, a code or an error, may be sent to this redirect URI for the request's
     * principal: one on the allowlist or loopback for anyone, one the user trusts only for them.
     */
    boolean mayAnswer(String uri, Authentication principal) {
        return serverWide(uri) || trusted.trusts(principal, uri);
    }

    /** On the allowlist or loopback: a URI any user's code may go to. */
    boolean serverWide(String uri) {
        return allowlisted(uri) || loopback(uri) != null;
    }

    boolean allowlisted(String uri) {
        return allowlist.contains(uri);
    }

    /** No authentication on it, so the error handler never sends it to the URI it names. */
    static OAuth2AuthorizationCodeRequestAuthenticationException untrusted(String uri) {
        return new OAuth2AuthorizationCodeRequestAuthenticationException(
                new OAuth2Error(UNTRUSTED_REDIRECT_URI, uri, null), null);
    }

    /** Allowlisted, loopback, or one a user could trust; the same rule for DCR and metadata documents. */
    boolean registrable(String uri) {
        return allowlisted(uri) || clean(loopback(uri)) || trustable(uri);
    }

    /**
     * Whether a user could trust the URI: {@code https} to a host that the browser and this server
     * read the same way, no user info, no fragment, at most {@link #MAX_TRUSTED_URI_LENGTH}
     * characters. A host with a percent escape or one {@link java.net.URI} cannot read is refused:
     * Spring reads {@code good.com%2eevil.com} literally, where the browser goes to
     * {@code good.com.evil.com}, so the page would name one host and send the user to another.
     */
    static boolean trustable(String uri) {
        if (uri == null || uri.length() > MAX_TRUSTED_URI_LENGTH) {
            return false;
        }
        UriComponents parsed = parsed(uri);
        return parsed != null
                && "https".equals(parsed.getScheme())
                && StringUtils.hasText(parsed.getHost())
                && !parsed.getHost().contains("%")
                && parsed.getHost().equalsIgnoreCase(hostOf(uri))
                && clean(parsed);
    }

    /** The host as {@link java.net.URI} reads it, the one reader of a host shown to a user; null if none. */
    static String hostOf(String uri) {
        try {
            return URI.create(uri).getHost();
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static boolean clean(UriComponents parsed) {
        return parsed != null && parsed.getUserInfo() == null && parsed.getFragment() == null;
    }

    static boolean matchesRegistered(String requested, Collection<String> registered) {
        if (registered.contains(requested)) {
            return true;
        }
        UriComponents asked = loopback(requested);
        if (asked == null) {
            return false;
        }
        String portless = withoutPort(asked);
        return registered.stream()
                .map(RedirectUriPolicy::loopback)
                .filter(r -> r != null)
                .map(RedirectUriPolicy::withoutPort)
                .anyMatch(portless::equals);
    }

    /**
     * The URI parsed, when it is {@code http} to a loopback host; otherwise null. Parsed as already
     * encoded, as the authorize endpoint's answer will build it, so a URI that answer could not
     * build is never registered.
     */
    private static UriComponents loopback(String uri) {
        UriComponents parsed = parsed(uri);
        return parsed != null && "http".equals(parsed.getScheme()) && isLoopback(parsed.getHost()) ? parsed : null;
    }

    private static UriComponents parsed(String uri) {
        try {
            return UriComponentsBuilder.fromUriString(uri).build(true);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String withoutPort(UriComponents uri) {
        return UriComponentsBuilder.newInstance()
                .uriComponents(uri)
                .port(null)
                .build()
                .toUriString();
    }
}
