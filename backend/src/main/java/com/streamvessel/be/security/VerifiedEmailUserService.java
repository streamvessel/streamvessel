package com.streamvessel.be.security;

import org.springframework.security.oauth2.client.userinfo.OAuth2UserRequest;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserService;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.oidc.StandardClaimNames;
import org.springframework.security.oauth2.core.user.OAuth2User;

/** Fails any OAuth2 or OIDC sign-in whose principal does not carry an email with {@code email_verified: true}. */
public class VerifiedEmailUserService<R extends OAuth2UserRequest, U extends OAuth2User>
        implements OAuth2UserService<R, U> {

    private final OAuth2UserService<R, U> delegate;

    public VerifiedEmailUserService(OAuth2UserService<R, U> delegate) {
        this.delegate = delegate;
    }

    @Override
    public U loadUser(R userRequest) throws OAuth2AuthenticationException {
        U user = delegate.loadUser(userRequest);
        if (user.getAttribute(StandardClaimNames.EMAIL) == null
                || !Boolean.TRUE.equals(user.getAttribute(StandardClaimNames.EMAIL_VERIFIED))) {
            String message = "The provider has not verified this account's email address";
            throw new OAuth2AuthenticationException(new OAuth2Error("email_unverified", message, null), message);
        }
        return user;
    }
}
