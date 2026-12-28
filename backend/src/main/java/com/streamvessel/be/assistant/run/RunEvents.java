package com.streamvessel.be.assistant.run;

/** Where a run's events go. {@link #cancelled()} turns true once the client has gone. */
interface RunEvents {

    void send(AgUiEvent event);

    boolean cancelled();
}
