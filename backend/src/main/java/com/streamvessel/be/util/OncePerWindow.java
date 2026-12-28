package com.streamvessel.be.util;

import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Lets an action through at most once per window.
 *
 * <p>The window advances only when {@link #commit} is called, so an action that fails does not
 * consume it — one provider outage cannot silence the next window's notification. In memory on
 * purpose: a restart allows one extra pass, which is harmless for the digests this gates.
 *
 * <p>Two threads can both claim the same window and both act: {@code commit} is a CAS that simply
 * loses. That is the same harmless duplicate a restart already allows, and it is why this gates
 * notifications rather than anything that must happen once.
 */
public class OncePerWindow {

    private final Duration window;
    private final AtomicReference<Instant> lastAt = new AtomicReference<>(Instant.EPOCH);

    public OncePerWindow(Duration window) {
        this.window = window;
    }

    /** @return the window's start marker to pass back to {@link #commit}, or null if not due */
    public Instant claim(Instant now) {
        Instant last = lastAt.get();
        return last.isBefore(now.minus(window)) ? last : null;
    }

    public void commit(Instant claimed, Instant now) {
        lastAt.compareAndSet(claimed, now);
    }
}
