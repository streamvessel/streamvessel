package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import java.util.List;
import java.util.UUID;

/**
 * A tool call with what it touches. {@code buckets} are the buckets it changes or creates in: for a
 * move both, for a copy the destination. {@code reachesBeyondView} is the cross-place rule: a write
 * outside the bucket on screen, or after the run read another connection.
 */
public record ClassifiedCall(
        ToolCall call,
        CallClass callClass,
        ChangeAction action,
        UUID connectionId,
        List<String> buckets,
        boolean reachesBeyondView) {

    ChangeArguments arguments() {
        return ChangeArguments.of(call.arguments());
    }

    /** Asks before running, consent aside: every change, and a create beyond the view. */
    public boolean asks() {
        return callClass == CallClass.CHANGE || (callClass == CallClass.CREATE && reachesBeyondView);
    }
}
