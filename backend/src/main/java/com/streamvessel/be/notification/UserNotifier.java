package com.streamvessel.be.notification;

import java.util.Set;

/**
 * Tells users about something that happened to their account. The caller says who and what; the
 * notifier decides whether, when and how to reach each user, so no feature depends on email.
 *
 * Asynchronous: returns at once and never throws because a message could not be delivered.
 */
public interface UserNotifier {

    void notifyUser(Set<Long> userIds, Notification notification);
}
