package com.streamvessel.be.webhook;

import com.streamvessel.be.mcp.token.McpTokenRevocationListener;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * An automation ends with the token that created it; otherwise it would be a standing data feed
 * nobody can see. Revocation deletes them in the revoking transaction; {@link WebhookTokenSweeper}
 * handles expiry.
 */
@Component
@RequiredArgsConstructor
public class WebhookTokenCleanup implements McpTokenRevocationListener {

    private final WebhookSubscriptionRepository subscriptions;
    private final WebhookActivityRepository activities;
    private final WebhookDeliveryRepository deliveries;
    private final WebhookEventRepository events;

    @Override
    public void revoked(UUID tokenId) {
        deleteAll(subscriptions.findIdsByTokenId(tokenId));
    }

    /**
     * No foreign keys (see V040), so this also deletes each subscription's child rows. Children are
     * only written under their subscription's row lock, so deleting the subscriptions first waits for
     * a folder check saving and lets a later one find nothing; one at a time, in the same order
     * everywhere, so two deletes never hold rows the other wants.
     */
    @Transactional
    public void deleteAll(Collection<UUID> ids) {
        if (ids.isEmpty()) {
            return;
        }
        ids.stream().sorted().forEach(id -> subscriptions.deleteAllByIdInBatch(List.of(id)));
        events.deleteAllByDeliveryOfSubscriptionIn(ids);
        deliveries.deleteAllBySubscriptionIdIn(ids);
        activities.deleteAllBySubscriptionIdIn(ids);
    }
}
