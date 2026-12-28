package com.streamvessel.be.ee.provider.federation;

import com.streamvessel.be.provider.federation.NoFederatedKeysException;

/**
 * Stream Vessel can no longer get this user's keys until they sign in through the provider's
 * console again: in bridge mode, their sign-in identity is gone. A 409 with {@code errorCode:
 * FederatedSignInRequired}.
 */
public class FederatedSignInRequiredException extends NoFederatedKeysException {

    public static final String ERROR_CODE = "FederatedSignInRequired";

    public FederatedSignInRequiredException(long userId) {
        super("User " + userId + " must sign in through the storage provider again");
    }

    @Override
    public String errorCode() {
        return ERROR_CODE;
    }
}
