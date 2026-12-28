package com.streamvessel.be.assistant.run.dto;

import java.util.List;

/**
 * A thread as the user saw it, for a tab that reloads: AG-UI messages, never file contents or the
 * explorer's view. {@code running} is true while a run on it is still going. {@code interrupted} is
 * true when its last run ended before it finished: the tab left mid-answer, or an error.
 */
public record ThreadTranscript(
        String threadId, boolean running, boolean interrupted, List<TranscriptMessage> messages) {

    /** A thread this user has no conversation on: never started, expired, or someone else's. */
    public static ThreadTranscript empty(String threadId) {
        return new ThreadTranscript(threadId, false, false, List.of());
    }
}
