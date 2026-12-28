package com.streamvessel.be.mcp;

import org.springframework.ai.mcp.annotation.context.McpSyncRequestContext;

/**
 * Progress from a tool that walks a prefix, for the clients that asked to see it.
 *
 * A walk can spend many round trips before it answers, and a client that sent a progress token gets
 * nothing until it does. Nothing is sent to a client that sent no token — and the token is checked
 * here rather than left to Spring AI, which logs a warning and drops the notification. Emitted once
 * per page, that warning would be a log line per page for every client that never opted in.
 *
 * No total is reported. A walk does not know how many objects it will see until it has seen them,
 * and a total invented from the ceiling would render a run that finished early as one that stalled.
 */
public final class McpProgress {

    private final McpSyncRequestContext context;
    private final String unit;
    private final boolean wanted;
    private int done;

    private McpProgress(McpSyncRequestContext context, String unit) {
        this.context = context;
        this.unit = unit;
        // Blank as well as null: Spring AI treats an empty token as unsupported and logs the very
        // warning this check exists to avoid.
        Object token = context == null || context.request() == null
                ? null
                : context.request().progressToken();
        this.wanted = token != null && !(token instanceof String text && text.isBlank());
    }

    /** @param context null when the call did not come through the transport, as every tool unit
     *                test does — then nothing is ever sent. */
    public static McpProgress of(McpSyncRequestContext context, String unit) {
        return new McpProgress(context, unit);
    }

    /**
     * Counts {@code delta} more and sends one update, or counts and says nothing. The running total
     * lives here so a caller does not keep a second one purely to report it.
     *
     * Never fails the call: the work is already done, and a client that cannot be told about it must
     * not turn a finished delete into an error.
     */
    public void advance(int delta) {
        done += delta;
        if (!wanted) {
            return;
        }
        int total = done;
        try {
            context.progress(spec -> spec.progress((double) total).message("%d %s so far".formatted(total, unit)));
        } catch (RuntimeException ignored) {
            // A dead or slow client is not this call's problem.
        }
    }
}
