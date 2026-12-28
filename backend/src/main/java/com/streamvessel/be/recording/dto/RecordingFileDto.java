package com.streamvessel.be.recording.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * One recording file. {@code name} is unique within its meeting and is the name the archive
 * writes; {@code status} is Zoom's, and only {@code completed} files are offered for view, copy
 * and archive.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record RecordingFileDto(
        String id,
        String name,
        String fileType,
        String kind,
        String recordingType,
        long size,
        String recordingStart,
        String recordingEnd,
        String status) {}
