package com.streamvessel.be.zoom.api;

import java.time.Instant;

/** One entry of a meeting's {@code recording_files}, as Zoom sent it. */
public record ZoomFile(
        String id,
        String fileType,
        String fileExtension,
        String recordingType,
        long fileSize,
        Instant recordingStart,
        Instant recordingEnd,
        String status,
        String downloadUrl) {

    public boolean completed() {
        return "completed".equalsIgnoreCase(status);
    }
}
