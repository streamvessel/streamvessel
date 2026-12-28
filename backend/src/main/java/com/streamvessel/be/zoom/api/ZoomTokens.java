package com.streamvessel.be.zoom.api;

import com.streamvessel.be.recording.oauth.OAuthTokens;

/** What Zoom's token endpoint answered. The refresh token rotates: the old one is spent. */
public record ZoomTokens(String accessToken, String refreshToken, long expiresInSeconds) implements OAuthTokens {

    @Override
    public String toString() {
        return "ZoomTokens[expiresInSeconds=" + expiresInSeconds + "]";
    }
}
