package com.streamvessel.be.assistant.run;

/** How a tool call is treated: see docs/design-notes/assistant.md, Tools. */
public enum CallClass {
    /** Reads only; never asks. */
    READ,
    /** Creates new files; asks only outside the bucket on screen or after reading another connection. */
    CREATE,
    /** Alters or removes existing data; asks unless consent covers it. */
    CHANGE
}
