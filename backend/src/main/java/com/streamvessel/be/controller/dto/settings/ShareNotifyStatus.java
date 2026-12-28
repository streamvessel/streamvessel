package com.streamvessel.be.controller.dto.settings;

/**
 * The owner's view of {@code NotifyStatus}, without SENDING. The constants keep the stored names,
 * so the JSON is unchanged.
 */
public enum ShareNotifyStatus {
    PENDING,
    SENT,
    FAILED,
    SKIPPED
}
