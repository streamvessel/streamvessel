package com.streamvessel.be.webex.api;

import com.streamvessel.be.recording.oauth.OAuthTokens;

/** What Webex's token endpoint answered. {@code refreshToken} is null when a refresh kept the old one. */
public record WebexTokens(String accessToken, String refreshToken, long expiresInSeconds) implements OAuthTokens {

    @Override
    public String toString() {
        return "WebexTokens[expiresInSeconds=" + expiresInSeconds + "]";
    }
}
