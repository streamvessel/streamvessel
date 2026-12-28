package com.streamvessel.be.ee.provider.federation;

import com.streamvessel.be.ee.provider.signer.TokenPurpose;

/**
 * Where the token traded for a user's storage keys comes from. In bridge mode (A′) Stream Vessel
 * signs it ({@link SignerTokenSource}); a provider's login service (A) is a later source. No bean
 * means this install has no way to get a federated connection's keys.
 */
public interface WebIdentityTokenSource {

    /**
     * A token for the user's identity at {@code issuer}, to hand to the STS once.
     *
     * @throws FederatedSignInRequiredException when only the user signing in again can give one
     */
    String tokenFor(long userId, String issuer, TokenPurpose purpose);
}
