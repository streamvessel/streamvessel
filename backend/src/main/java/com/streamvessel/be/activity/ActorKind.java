package com.streamvessel.be.activity;

/** Whose hand made a change on a connection. */
public enum ActorKind {
    OWNER,
    /** Someone the connection is shared with. */
    RECIPIENT
}
