package com.streamvessel.be.provider.federation;

import java.util.UUID;
import lombok.Getter;

/**
 * The user asked to edit, test or delete a federated connection. The provider sign-in owns it, so
 * only the provider can change it. A 403 with {@code errorCode: FederatedConnectionLocked}.
 */
@Getter
public class FederatedConnectionLockedException extends RuntimeException {

    public static final String ERROR_CODE = "FederatedConnectionLocked";

    private final UUID connectionId;

    public FederatedConnectionLockedException(UUID connectionId) {
        super("Federated connection " + connectionId + " is managed by the storage provider");
        this.connectionId = connectionId;
    }
}
