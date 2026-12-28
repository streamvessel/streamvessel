package com.streamvessel.be.notification;

import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * A placeholder until the real notifier lands. Logs the topic and user ids, never the data, which
 * can hold customer names.
 */
@Slf4j
@Component
class LoggingUserNotifier implements UserNotifier {

    @Override
    public void notifyUser(Set<Long> userIds, Notification notification) {
        log.info("Would notify users {} about {}", userIds, notification.topic());
    }
}
