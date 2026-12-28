package com.streamvessel.be.recording.oauth;

/**
 * What a provider's token endpoint answered. {@code refreshToken} is null when a refresh kept the old
 * one, which {@link OAuthTokenService} then keeps.
 */
public interface OAuthTokens {

    String accessToken();

    String refreshToken();

    long expiresInSeconds();
}
