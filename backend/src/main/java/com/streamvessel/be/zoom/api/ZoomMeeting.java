package com.streamvessel.be.zoom.api;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** A meeting's recordings, from either the user listing or {@code GET /meetings/{uuid}/recordings}. */
public record ZoomMeeting(
        String uuid,
        long id,
        String topic,
        Instant startTime,
        int duration,
        String hostId,
        String hostEmail,
        long totalSize,
        List<ZoomFile> files) {

    /** This meeting with {@code other}'s files added, each file once, and the size of them all. */
    public ZoomMeeting withFilesOf(ZoomMeeting other) {
        Map<String, ZoomFile> byId = new LinkedHashMap<>();
        files.forEach(f -> byId.put(f.id(), f));
        other.files.forEach(f -> byId.putIfAbsent(f.id(), f));
        List<ZoomFile> merged = List.copyOf(byId.values());
        long size = merged.stream().mapToLong(ZoomFile::fileSize).sum();
        return new ZoomMeeting(uuid, id, topic, startTime, duration, hostId, hostEmail, size, merged);
    }
}
