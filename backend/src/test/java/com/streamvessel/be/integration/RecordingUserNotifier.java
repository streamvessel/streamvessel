package com.streamvessel.be.integration;

import com.streamvessel.be.notification.Notification;
import com.streamvessel.be.notification.UserNotifier;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/** Keeps what the app tells users, at once, so a test can assert on it. */
public class RecordingUserNotifier implements UserNotifier {

    public record Sent(Set<Long> userIds, Notification notification) {}

    private final List<Sent> sent = new ArrayList<>();

    @Override
    public synchronized void notifyUser(Set<Long> userIds, Notification notification) {
        sent.add(new Sent(Set.copyOf(userIds), notification));
    }

    public synchronized List<Sent> sent() {
        return List.copyOf(sent);
    }

    public synchronized void clear() {
        sent.clear();
    }
}
