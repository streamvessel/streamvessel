package com.streamvessel.be.webhook.check;

import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.webhook.AutomationGateways;
import com.streamvessel.be.webhook.AutomationGateways.AccessLost;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * The check's view of {@link AutomationGateways}: a gone token and lost access are told apart,
 * because the first deletes the automation and the second turns it off.
 */
@Component
@FolderChecksEnabled
@RequiredArgsConstructor
class AutomationGatewayFactory {

    private final AutomationGateways gateways;

    /**
     * @throws TokenGoneException when the token that made it was revoked or expired
     * @throws AccessLostException when the automation no longer reaches its folder; anything else
     *     thrown is a failure to retry
     */
    StorageGateway gatewayFor(WatchedFolder folder) {
        try {
            return gateways.open(
                    folder.ownerId(), folder.tokenId(), folder.connectionId(), folder.bucket(), folder.path());
        } catch (AccessLost lost) {
            if (lost.reason() == AccessLost.Reason.TOKEN_ENDED) {
                throw new TokenGoneException();
            }
            throw new AccessLostException();
        }
    }

    /** The automation is deleted with its token, as on revocation, rather than turned off. */
    static final class TokenGoneException extends RuntimeException {
        TokenGoneException() {
            super(null, null, false, false);
        }
    }

    static final class AccessLostException extends RuntimeException {
        AccessLostException() {
            super(null, null, false, false);
        }
    }
}
