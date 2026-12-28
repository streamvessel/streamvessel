package com.streamvessel.be.webhook;

import com.streamvessel.be.notification.Notification;
import com.streamvessel.be.notification.UserNotifier;
import com.streamvessel.be.webhook.dto.ActivityAction;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * What automations tell their owners, in one place so the folder check and the delivery loop send
 * the same thing. Call it only after the change has committed.
 */
@Component
public class AutomationNotifications {

    private static final String TURNED_OFF = "automation.turned_off";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final UserNotifier userNotifier;
    private final String automationsPage;

    AutomationNotifications(UserNotifier userNotifier, @Value("${app.front-end.base-url}") String baseUrl) {
        this.userNotifier = userNotifier;
        this.automationsPage = WebhookSubscriptionService.approvalUrl(baseUrl);
    }

    /** {@code reason} is the action of the activity row written with the turn-off. */
    public void turnedOff(UUID automationId, Long ownerId, String automationName, ActivityAction reason) {
        userNotifier.notifyUser(
                Set.of(ownerId),
                new Notification(
                        TURNED_OFF,
                        Map.of(
                                "automationId",
                                automationId.toString(),
                                "automationName",
                                automationName,
                                "reason",
                                JSON.convertValue(reason, String.class),
                                "automationsPage",
                                automationsPage)));
    }
}
