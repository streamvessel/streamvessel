package com.streamvessel.be.recording.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/**
 * One recording folder: a Zoom meeting, a Webex recording. {@code startTime} is ISO-8601 UTC;
 * {@code folderName} is in the host's time zone.
 */
public record MeetingDto(
        String uuid,
        long id,
        String topic,
        String startTime,
        int duration,
        @JsonInclude(JsonInclude.Include.NON_NULL) String hostEmail,
        String folderName,
        long totalSize,
        List<RecordingFileDto> files) {}
