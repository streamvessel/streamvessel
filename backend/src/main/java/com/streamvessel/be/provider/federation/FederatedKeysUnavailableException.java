package com.streamvessel.be.provider.federation;

import java.util.UUID;
import lombok.Getter;

/**
 * A federated connection's keys cannot be had here: this install has no way to get a token for its
 * user (no bridge mode), or a path asked for a stored secret it does not have. A 503 with {@code
 * errorCode: FederatedKeysUnavailable}.
 */
@Getter
public class FederatedKeysUnavailableException extends NoFederatedKeysException {

    public static final String ERROR_CODE = "FederatedKeysUnavailable";

    private final UUID connectionId;

    public FederatedKeysUnavailableException(UUID connectionId) {
        super("Keys for federated connection " + connectionId + " are not available");
        this.connectionId = connectionId;
    }

    @Override
    public String errorCode() {
        return ERROR_CODE;
    }
}
