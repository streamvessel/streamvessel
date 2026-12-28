package com.streamvessel.be.provider.federation;

/** Stream Vessel has no keys for a federated connection's user, and retrying will not change that. */
public abstract class NoFederatedKeysException extends FederatedKeysException {

    protected NoFederatedKeysException(String message) {
        super(message);
    }
}
