package com.streamvessel.be.repository.entity;

/**
 * Where a {@code (connection, recipient)} pair stands with its notification.
 *
 * <p>{@code SKIPPED} is written by V009 and by nothing else — it marks a share that predates
 * notification. Reaching for it on a suppression would silence that pair permanently.
 *
 * <p>The grant path claims every status but {@code SENDING}: what stops a re-grant re-mailing is
 * that its invitation insert never happens a second time, not this status.
 */
public enum NotifyStatus {
    PENDING,
    SENDING,
    SENT,
    FAILED,
    SKIPPED
}
