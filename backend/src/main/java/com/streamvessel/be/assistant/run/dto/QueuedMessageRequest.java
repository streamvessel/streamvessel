package com.streamvessel.be.assistant.run.dto;

/** A message for the run in progress; {@code messageId} comes back in its {@code sv.queued_message_taken} event. */
public record QueuedMessageRequest(String messageId, String content) {}
