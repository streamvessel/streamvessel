package com.streamvessel.be.notification;

import java.util.Map;

/**
 * What to tell users about.
 *
 * @param topic what happened, such as {@code automation.turned_off}; the notifier picks the
 *     message by it
 * @param data everything that message needs, already resolved, so the notifier never reads
 *     another feature's tables
 */
public record Notification(String topic, Map<String, String> data) {

    public Notification {
        data = Map.copyOf(data);
    }
}
