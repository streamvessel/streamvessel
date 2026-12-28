package com.streamvessel.be.recording;

import java.time.Instant;
import java.util.List;

/**
 * One recording as the archive copies it: a meeting on Zoom, one recording of a meeting on Webex.
 *
 * @param userId the provider's id for the user, recorded on each item; Webex records {@code me}
 *     for the connecting user, which its source reads back
 * @param id the provider's id for the recording, the unit a whole-recording trash acts on
 * @param parent the key path above the recording's folder, {@code ''} or ending in {@code /}:
 *     the host segment on a company connection and {@code yyyy/MM}
 * @param folderName the recording's folder, as the Explorer names it
 * @param complete whether {@code files} holds every file of the recording, or only those its
 *     listing names ({@link RecordingSource#details} has the rest)
 * @param fetchedAt when the files' download locators were read, for a source whose links expire;
 *     null otherwise
 */
public record SourceRecording(
        String userId,
        String id,
        Instant startTime,
        String parent,
        String folderName,
        List<SourceFile> files,
        boolean complete,
        Instant fetchedAt) {

    /** A recording listed with every one of its files, whose locators do not expire. */
    public SourceRecording(
            String userId, String id, Instant startTime, String parent, String folderName, List<SourceFile> files) {
        this(userId, id, startTime, parent, folderName, files, true, null);
    }
}
