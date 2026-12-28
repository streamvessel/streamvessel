package com.streamvessel.be.ee.provider.federation;

import com.streamvessel.be.provider.federation.NoFederatedKeysException;

/**
 * The provider's STS refused a trade because the token names a policy it no longer has. Only the
 * provider's admin can fix it, so a 403 with {@code errorCode: ProviderPolicyMissing}, never
 * retried.
 */
public class ProviderPolicyMissingException extends NoFederatedKeysException {

    public static final String ERROR_CODE = "ProviderPolicyMissing";

    public ProviderPolicyMissingException(String providerMessage) {
        super("The storage provider refused a trade naming a policy it does not have: " + providerMessage);
    }

    @Override
    public String errorCode() {
        return ERROR_CODE;
    }
}
