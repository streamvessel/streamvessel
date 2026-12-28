package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.ActorType;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import java.time.Instant;
import java.util.UUID;

/** Automations for tests: valid, active, watching {@code media/in/} and sending to {@code host}. */
public final class TestAutomations {

    private TestAutomations() {}

    /** Not saved; its first check is due one second before {@code now}. */
    public static WebhookSubscription watching(Long userId, String host, Instant now) {
        WebhookSubscription automation = new WebhookSubscription();
        automation.setUserId(userId);
        automation.setName("watch");
        automation.setConnectionId(UUID.randomUUID());
        automation.setBucket("media");
        automation.setPrefix("in/");
        automation.setRecursive(true);
        automation.setIntervalSeconds(300);
        automation.setTargetUrl("https://" + host + "/webhook/1");
        automation.setTargetHost(host);
        automation.setLinkMinutes(60);
        automation.setSignatureEnabled(false);
        automation.setSalt("salt");
        automation.setHeaderName("X-Key");
        automation.setStatus(AutomationStatus.ACTIVE);
        automation.setNextCheckAt(now.minusSeconds(1));
        automation.setCreatedAt(now);
        automation.setCreatedByType(ActorType.WEB);
        return automation;
    }
}
