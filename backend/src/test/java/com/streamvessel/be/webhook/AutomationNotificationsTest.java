package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.notification.Notification;
import com.streamvessel.be.notification.UserNotifier;
import com.streamvessel.be.webhook.dto.ActivityAction;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class AutomationNotificationsTest {

    private final UserNotifier userNotifier = mock(UserNotifier.class);
    private final AutomationNotifications notifications =
            new AutomationNotifications(userNotifier, "https://app.streamvessel.test/");

    @Test
    void aTurnOffGoesToTheOwnerWithEverythingTheMessageNeeds() {
        UUID automationId = UUID.randomUUID();

        notifications.turnedOff(automationId, 7L, "Invoices to n8n", ActivityAction.TOO_LARGE);

        ArgumentCaptor<Notification> notification = ArgumentCaptor.forClass(Notification.class);
        verify(userNotifier).notifyUser(eq(Set.of(7L)), notification.capture());
        assertThat(notification.getValue().topic()).isEqualTo("automation.turned_off");
        assertThat(notification.getValue().data())
                .containsEntry("automationId", automationId.toString())
                .containsEntry("automationName", "Invoices to n8n")
                .containsEntry("reason", "too_large")
                .containsEntry("automationsPage", "https://app.streamvessel.test/automations");
    }
}
