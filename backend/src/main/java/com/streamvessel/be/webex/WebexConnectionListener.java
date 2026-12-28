package com.streamvessel.be.webex;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.service.account.ConnectionDeletedEvent;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.event.EventListener;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Deleting a Webex connection removes its webhook at Webex, which only its token can do. The token
 * is read inside the delete, first of its listeners, before ArchiveConnectionListener deletes the
 * row; every Webex call (a refresh, the webhook's removal) runs only once the delete has committed,
 * so a Webex failure can neither roll the delete back nor hold its locks. Best effort: a webhook
 * left behind only sends events this server ignores.
 */
@Slf4j
@Component
@RequiredArgsConstructor
class WebexConnectionListener {

    private final S3ConnectionRepository connections;
    private final WebexProperties properties;
    private final WebexTokenService tokenService;
    private final WebexWebhooks webhooks;

    @EventListener
    @Order(Ordered.HIGHEST_PRECEDENCE)
    void onConnectionDeleted(ConnectionDeletedEvent event) {
        UUID id = event.connectionId();
        if (!properties.receivesWebhooks() || connections.existsById(id)) {
            return;
        }
        tokenService
                .held(id)
                .ifPresent(held -> afterCommit(() -> {
                    try {
                        webhooks.unregister(id, tokenService.accessToken(held));
                    } catch (RuntimeException e) {
                        log.warn("Could not remove the Webex webhook of deleted connection {}", id, e);
                    }
                }));
    }

    private static void afterCommit(Runnable action) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            action.run();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                action.run();
            }
        });
    }
}
