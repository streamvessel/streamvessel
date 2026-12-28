package com.streamvessel.be.assistant.run;

/** What a confirmation asks about. */
public enum ChangeAction {
    /** New files outside the bucket on screen, or after reading another connection. */
    CREATE,
    OVERWRITE,
    MOVE,
    DELETE,
    SET_METADATA,
    SET_STORAGE_CLASS,
    ABORT_UPLOADS
}
