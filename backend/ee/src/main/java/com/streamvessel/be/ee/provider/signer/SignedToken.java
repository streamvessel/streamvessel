package com.streamvessel.be.ee.provider.signer;

import java.time.Instant;

/**
 * A token the signer signed, to hand to the storage's STS once.
 *
 * @param token     the compact JWS; never logged
 * @param tokenId   its {@code jti}, which the log names
 * @param expiresAt its {@code exp}
 */
public record SignedToken(String token, String tokenId, Instant expiresAt) {

    @Override
    public String toString() {
        return "SignedToken[tokenId=" + tokenId + ", expiresAt=" + expiresAt + "]";
    }
}
