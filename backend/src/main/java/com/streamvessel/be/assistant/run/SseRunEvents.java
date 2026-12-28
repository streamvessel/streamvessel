package com.streamvessel.be.assistant.run;

import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.http.MediaType;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.json.JsonMapper;

/** Events onto the emitter, one at a time. A send that fails means the client left. */
final class SseRunEvents implements RunEvents {

    /** A run checks the stream this often at most; the heartbeat covers the time between. */
    static final Duration PROBE_GAP = Duration.ofMillis(500);

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final SseEmitter emitter;
    private final Runnable onCancel;
    private final AtomicBoolean cancelled = new AtomicBoolean();
    /** When the stream was last written: a write within {@link #PROBE_GAP} already probed it. */
    private volatile long lastWriteNanos = System.nanoTime();

    SseRunEvents(SseEmitter emitter, Runnable onCancel) {
        this.emitter = emitter;
        this.onCancel = onCancel;
    }

    @Override
    public synchronized void send(AgUiEvent event) {
        if (cancelled.get()) {
            return;
        }
        try {
            emitter.send(SseEmitter.event().data(JSON.writeValueAsString(event), MediaType.APPLICATION_JSON));
            lastWriteNanos = System.nanoTime();
        } catch (IOException | IllegalStateException gone) {
            cancel();
        }
    }

    synchronized void heartbeat() {
        if (cancelled.get()) {
            return;
        }
        try {
            emitter.send(SseEmitter.event().comment("keep-alive"));
            lastWriteNanos = System.nanoTime();
        } catch (IOException | IllegalStateException gone) {
            cancel();
        }
    }

    /**
     * Probes the stream with a comment first: the container notices a client that left only
     * when it writes, and a run must not go on to its next tool call for nobody.
     */
    @Override
    public boolean cancelled() {
        if (System.nanoTime() - lastWriteNanos > PROBE_GAP.toNanos()) {
            heartbeat();
        }
        return cancelled.get();
    }

    void cancel() {
        if (cancelled.compareAndSet(false, true)) {
            onCancel.run();
        }
    }

    /** A newer run on the same thread took over: this stream says so and ends at once. */
    void supersede(List<String> untakenMessageIds) {
        synchronized (this) {
            if (cancelled.get()) {
                return;
            }
            send(new AgUiEvent.RunError(
                    "AssistantSuperseded",
                    "This conversation continued in another tab or window.",
                    null,
                    untakenMessageIds));
            if (cancelled.compareAndSet(false, true)) {
                emitter.complete();
            }
        }
        onCancel.run();
    }

    void complete() {
        if (cancelled.compareAndSet(false, true)) {
            emitter.complete();
        }
    }
}
