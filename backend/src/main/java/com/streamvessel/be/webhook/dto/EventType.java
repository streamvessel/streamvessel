package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonValue;

/**
 * The wire form is also what {@code webhook_event.type} stores. {@code object.deleted} and
 * {@code object.metadata_updated} arrive with stage 2.
 */
public enum EventType {
    /** A file was added or replaced. */
    OBJECT_CREATED("object.created"),
    /** A test found no matching file; the event carries no file fields. */
    AUTOMATION_TEST("automation.test");

    private final String wireName;

    EventType(String wireName) {
        this.wireName = wireName;
    }

    @JsonValue
    public String wireName() {
        return wireName;
    }
}
