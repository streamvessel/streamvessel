package com.streamvessel.be.assistant.run;

/** Which MCP file permissions a tool call needs: see docs/design-notes/assistant.md, Tools. */
public enum CallClass {
    /** List and Open. */
    READ,
    /** List, Open and Write: new files that replace nothing. */
    CREATE,
    /** Every permission: it alters or removes existing data. */
    CHANGE
}
