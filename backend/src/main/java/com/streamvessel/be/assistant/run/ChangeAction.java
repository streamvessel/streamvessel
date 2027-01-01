package com.streamvessel.be.assistant.run;

/** What a tool call does (docs/design-notes/assistant.md, Tools). */
public enum ChangeAction {
    READ,
    CREATE,
    OVERWRITE,
    MOVE,
    DELETE,
    SET_METADATA,
    SET_STORAGE_CLASS,
    ABORT_UPLOADS
}
