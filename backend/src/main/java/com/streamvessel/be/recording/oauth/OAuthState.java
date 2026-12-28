package com.streamvessel.be.recording.oauth;

import java.time.Instant;
import java.util.UUID;

/**
 * What a sign-in's {@code state} carries from authorize to completion. Sealed
 * ({@link OAuthStateSealer}), so the client only passes it through; {@code connectionId} is set when
 * the sign-in reconnects an existing row.
 */
public record OAuthState<K extends GrantKind>(
        Long userId, K kind, String codeVerifier, String redirectUri, UUID connectionId, Instant expiresAt) {

    @Override
    public String toString() {
        return "OAuthState[userId=" + userId + ", kind=" + kind + ", connectionId=" + connectionId + "]";
    }
}
