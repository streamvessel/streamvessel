package com.streamvessel.be.recording;

/** A download with the name and extension the Explorer shows for it. */
public record NamedRecordingDownload(String name, String extension, RecordingDownload download) {}
