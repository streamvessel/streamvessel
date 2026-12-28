package com.streamvessel.be.security;

/**
 * What the OAuth2 {@code state} carries beyond Spring's own CSRF token.
 *
 * {@code redirectUri} is the ordinary web login's post-login path. The other three belong to a
 * packaged client signing in through {@code chrome.identity.launchWebAuthFlow}: where to hand the
 * authorization code back, the PKCE challenge that code will be bound to, and a fingerprint of
 * whoever the browser session was already signed in as when the flow started.
 *
 * {@code priorPrincipal} is a hash rather than the name itself. The state travels through the
 * identity provider, and the web session may well be a different account with a different provider
 * — not something Google should learn on a GitHub sign-in. A hash still answers the only question
 * the success handler asks of it: same principal, or not.
 */
public record StateWithRedirectURI(
        String token, String redirectUri, String clientCallback, String codeChallenge, String priorPrincipal) {

    /** The ordinary web login, which has no packaged client behind it. */
    public StateWithRedirectURI(String token, String redirectUri) {
        this(token, redirectUri, null, null, null);
    }

    public boolean isPackagedClient() {
        return clientCallback != null && !clientCallback.isBlank();
    }
}
