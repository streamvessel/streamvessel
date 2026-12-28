package com.streamvessel.be.webhook;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.time.Clock;
import lombok.RequiredArgsConstructor;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Deletes automations whose token expired, or was revoked or deleted without the listener firing.
 * Idempotent, so two instances running it at once is harmless.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.AUTOMATIONS)
@RequiredArgsConstructor
public class WebhookTokenSweeper {

    private final WebhookSubscriptionRepository subscriptions;
    private final WebhookTokenCleanup cleanup;
    private final Clock clock;

    @Scheduled(fixedDelayString = "${app.automations.token-sweep-interval:PT10M}")
    public void sweep() {
        cleanup.deleteAll(subscriptions.findIdsWithDeadToken(clock.instant()));
    }
}
