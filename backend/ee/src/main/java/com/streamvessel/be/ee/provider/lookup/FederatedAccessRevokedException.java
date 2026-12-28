package com.streamvessel.be.ee.provider.lookup;

import com.streamvessel.be.provider.federation.NoFederatedKeysException;
import lombok.Getter;

/**
 * The provider's storage no longer lets this user trade for keys. Signing in again will not help, so a 403 with
 * {@code errorCode: FederatedAccessRevoked}.
 */
@Getter
public class FederatedAccessRevokedException extends NoFederatedKeysException {

    public static final String ERROR_CODE = "FederatedAccessRevoked";

    public enum Reason {
        /** The provider's storage has no user by this name: deleted, or the root user while the install does not name it. */
        USER_GONE,
        USER_DISABLED,
        /** The user has no policy, directly or through an enabled group. */
        NO_POLICY
    }

    private final Reason reason;

    public FederatedAccessRevokedException(String username, Reason reason) {
        super("Provider user " + username + " may not trade for keys: " + reason);
        this.reason = reason;
    }

    @Override
    public String errorCode() {
        return ERROR_CODE;
    }
}
