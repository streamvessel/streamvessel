package com.streamvessel.be.recording;

import java.time.Instant;

/**
 * One file of a {@link SourceRecording}.
 *
 * @param id unique across the source connection: it keys the archive item
 * @param name unique within its recording; the archive writes it as the last key segment
 * @param kind one of the source's {@link RecordingSource#kinds()}
 * @param size in bytes, or below 0 when the listing does not say ({@link RecordingSource#size})
 * @param locator whatever the source needs to open it again (Zoom's download URL), or null
 */
public record SourceFile(
        String id, String name, String kind, long size, Instant recordingStart, String contentType, String locator) {

    public SourceFile withSize(long known) {
        return new SourceFile(id, name, kind, known, recordingStart, contentType, locator);
    }
}
