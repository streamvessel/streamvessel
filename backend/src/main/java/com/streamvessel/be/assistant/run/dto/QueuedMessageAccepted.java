package com.streamvessel.be.assistant.run.dto;

/** The message waits for the run's next step; its {@code message_taken} event says when it joined. */
public record QueuedMessageAccepted(boolean queued) {}
