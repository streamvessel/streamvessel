package com.streamvessel.be.security;

import java.util.Optional;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.core.oidc.StandardClaimNames;
import org.springframework.security.oauth2.core.user.OAuth2User;

/**
 * The verified email behind a Google, GitHub or email-code sign-in. Used at sign-in and for
 * sessions from before user ids were stored; requests otherwise find the account by user id
 * ({@link SignedInUser}).
 *
 * OAuth2 principals carry the email as an attribute; email-code principals use it as their name.
 * An OAuth2 email counts only with {@code email_verified: true}. An identity provider's sign-in has
 * no email here.
 */
public final class PrincipalEmail {

    private PrincipalEmail() {}

    public static Optional<String> of(Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return Optional.empty();
        }
        if (authentication instanceof UserSessionAuthentication session) {
            return session.signIn().flatMap(PrincipalEmail::of);
        }
        if (authentication.getPrincipal() instanceof OAuth2User oauth2User) {
            if (!Boolean.TRUE.equals(oauth2User.getAttribute(StandardClaimNames.EMAIL_VERIFIED))) {
                return Optional.empty();
            }
            return Optional.ofNullable(oauth2User.getAttribute(StandardClaimNames.EMAIL));
        }
        if (authentication instanceof AnonymousAuthenticationToken) {
            return Optional.empty();
        }
        return Optional.ofNullable(authentication.getName());
    }
}
