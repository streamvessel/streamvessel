package com.streamvessel.be.webex.api;

import java.time.Instant;

/**
 * A Webex recording, from the listing or its details. Only the details carry the temporary links
 * (null otherwise), each valid until {@code linksExpire}.
 *
 * @param status {@code available}, or {@code deleted} in the recycle bin
 */
public record WebexRecording(
        String id,
        String meetingId,
        String topic,
        Instant createTime,
        Instant timeRecorded,
        String hostEmail,
        String format,
        int durationSeconds,
        long sizeBytes,
        String status,
        String videoLink,
        String audioLink,
        String transcriptLink,
        Instant linksExpire) {

    /**
     * Not in the recycle bin. Webex's Meetings answers may leave {@code status} out, so only a stated
     * status other than {@code available} (such as {@code deleted}) counts against it.
     */
    public boolean available() {
        return status == null || status.isBlank() || "available".equalsIgnoreCase(status);
    }

    /** When the recording started: its recorded time, else when Webex created it. */
    public Instant start() {
        return timeRecorded != null ? timeRecorded : createTime;
    }
}
