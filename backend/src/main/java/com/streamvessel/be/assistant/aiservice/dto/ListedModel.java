package com.streamvessel.be.assistant.aiservice.dto;

import java.time.Instant;

/**
 * One model the form may offer. {@code description} and {@code recommended} come only from a list
 * this deployment chooses itself, never from the AI service; when null, the web app uses its own words.
 */
public record ListedModel(String id, String displayName, Instant createdAt, String description, Boolean recommended) {

    public static ListedModel listed(String id, String displayName, Instant createdAt) {
        return new ListedModel(id, displayName, createdAt, null, null);
    }
}
